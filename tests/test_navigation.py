import math
import struct
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from navigation import (WIND_BYTES, KNOTS, decode_wind, wind_from_ecef,
                        ecef_to_geo, smooth_bearing, parse_mcf_route, parse_mcf_plan, RouteFile, SharedWind)

def ecef(lat,lon):
    a=6378137.0; e2=0.00669437999014
    lat,lon=math.radians(lat),math.radians(lon)
    N=a/math.sqrt(1-e2*math.sin(lat)**2)
    return (N*math.cos(lat)*math.cos(lon),N*math.cos(lat)*math.sin(lon),N*(1-e2)*math.sin(lat))

def point(ident,index,lat,lon,kind='waypoint'):
    pos=' '.join(str(v) for v in ecef(lat,lon))
    return f'''<[tmnav_route_{kind}][{ident}][{index}]
                <[string8u][Identifier][{ident}]>
                <[vector3_float64][Position][{pos}]>
                <[uint64][Uid][123]>
              >'''

def config(*points):
    return '<[][navigation][]\n<[tmnav_route][Route][]\n<[list_tmnav_route_waypoint][Ways][]\n'+'\n'.join(points)+'\n>\n>\n>'

class NavigationTests(unittest.TestCase):
    def test_ecef(self):
        for lat,lon in [(0,0),(45.52,12.32),(-37.1,175.1),(89,-120),(53.63,9.99)]:
            la,lo=ecef_to_geo(*ecef(lat,lon))
            self.assertAlmostEqual(la,lat,places=7);self.assertAlmostEqual(lo,lon,places=7)
        # Published EDDH sample from IPACS developer's explanation.
        la,lo=ecef_to_geo(3732968.61267356,657432.275718391,5112456.17111327)
        self.assertAlmostEqual(la,53.63,places=1);self.assertAlmostEqual(lo,9.99,places=1)
        with self.assertRaises(ValueError): ecef_to_geo(0,0,0)
    def test_circular_filter(self):
        v=smooth_bearing(359,1,1)
        self.assertTrue(v>358 or v<2)
        self.assertTrue(0<smooth_bearing(1,359,0.5)<1)
        self.assertAlmostEqual(smooth_bearing(None,300,1),300)
        self.assertLess(smooth_bearing(90,110,1),103)
    def test_wind_from_direction(self):
        # At equator/prime meridian, ECEF +Y = east and +Z = north.
        d=wind_from_ecef(0,0,(0,10,0))
        self.assertAlmostEqual(d['wind_from_true'],270)
        self.assertAlmostEqual(d['wind_speed'],10*KNOTS)
        self.assertAlmostEqual(wind_from_ecef(0,0,(0,0,-10))['wind_from_true'],0)
        self.assertIsNone(wind_from_ecef(0,0,(0,0,0))['wind_from_true'])
        self.assertEqual(wind_from_ecef(0,0,(0,0,0))['wind_speed'],0)
        self.assertIsNone(wind_from_ecef(45,12,(0,999,0)))
        self.assertIsNone(wind_from_ecef(45,12,(0,float('nan'),0)))
        # Eastward wind velocity at Venice: a westerly wind.
        lon=math.radians(12.32)
        d=wind_from_ecef(45.52,12.32,(-math.sin(lon)*12,math.cos(lon)*12,0))
        self.assertAlmostEqual(d['wind_from_true'],270);self.assertAlmostEqual(d['wind_speed'],12*KNOTS)
    def test_live_wind_direction_regression(self):
        # Reported ND 256° / 5 kt vs cockpit 077° / 5 kt.
        # The reciprocal of 256° is 076°, within 1° of the cockpit.
        for bearing, expected in [(256,76),(0,180),(180,0),(359,179)]:
            angle=math.radians(bearing)
            speed=5/KNOTS
            d=wind_from_ecef(0,0,(0,speed*math.sin(angle),speed*math.cos(angle)))
            self.assertAlmostEqual(d['wind_from_true'],expected)
            self.assertAlmostEqual(d['wind_speed'],5)
    def test_decode_wind_matches_tcp(self):
        data=bytearray(WIND_BYTES)
        lat,lon=math.radians(45.52),math.radians(12.32)
        struct.pack_into('<QII',data,0,123,1,100)
        struct.pack_into('<ddd',data,16,lat,lon,4500)
        struct.pack_into('<ddd',data,192,-math.sin(lon)*12,math.cos(lon)*12,0)
        raw=dict(version='1.1.0',update_counter=99,latitude=lat,longitude=lon,altitude=4500)
        self.assertAlmostEqual(decode_wind(data,raw)['wind_from_true'],270)
        for changes in (dict(version='2.0'),dict(update_counter=10000),dict(latitude=0),dict(altitude=100),dict(update_counter=None)):
            self.assertIsNone(decode_wind(data,{**raw,**changes}))
        self.assertIsNone(decode_wind(data[:100],raw))
        struct.pack_into('<I',data,8,0)
        self.assertIsNone(decode_wind(data,raw))
        self.assertIsNone(SharedWind(enabled=False).read(raw))
    def test_route_order_and_scope(self):
        plan=config(point('DEST',4,46,13,'destination'),point('ORIG',0,45,12,'origin'),
                    point('MID',2,45.5,12.5))
        outside=point('UNRELATED',1,0,0)
        pts=parse_mcf_route(outside+plan)
        self.assertEqual([p['id'] for p in pts],['ORIG','MID','DEST'])
        self.assertAlmostEqual(pts[1]['lat'],45.5)
        self.assertAlmostEqual(pts[1]['lon'],12.5)
        self.assertEqual(parse_mcf_route(config()),[])
        with self.assertRaises(ValueError): parse_mcf_route(plan[:-4])
        with self.assertRaises(ValueError): parse_mcf_route(plan+config(point('OTHER',0,10,10)))
    def test_user_route_approach_placeholder(self):
        # Structure and position values copied from the user's screenshot;
        # destination is a synthetic continuation to exercise the gap.
        origin="""<[tmnav_route_origin][LIPZ][0]
            <[string8u][Identifier][LIPZ]>
            <[vector3_float64][Position][4374058.96002829 957853.954465722 4526880.32637968]>
        >"""
        runway="""<[tmnav_route_departure_runway][22R][1]
            <[string8u][Identifier][22R]>
            <[vector3_float64][Position][4373281.48160847 958280.51789463 4527536.7418686]>
        >"""
        approach="""<[tmnav_route_approach][I04LY][2]
            <[string8u][Identifier][I04LY]>
            <[vector3_float64][Position][0 0 0]>
            <[list_tmnav_route_modification][Modifications][]
            >
            <[string8u][Airport][LFMN]>
            <[vector3_float64][Direction][0 0 0]>
            <[float64][Elevation][3.3528]>
            <[string8u][Transition][]>
        >"""
        data=config(origin,runway,approach,point('LFMN',3,43.66,7.22,'destination')).replace('list_tmnav_route_waypoint','pointer_list_tmnav_route_way')
        plan=parse_mcf_plan(data)
        self.assertEqual([p['id'] for p in plan['points']],['LIPZ','22R','LFMN'])
        self.assertAlmostEqual(plan['points'][0]['lat'],45.5,places=1)
        self.assertFalse(plan['points'][1].get('gap_before',False))
        self.assertTrue(plan['points'][2]['gap_before'])
        self.assertEqual(plan['unresolved'],[{'id':'I04LY','kind':'tmnav_route_approach','reason':'no_coordinates','index':2}])
        self.assertEqual(parse_mcf_plan(config(approach))['points'],[])
        # A nonzero invalid vector is still rejected, not projected/fabricated.
        with self.assertRaises(ValueError):
            parse_mcf_plan(config(approach.replace('[0 0 0]','[1 2 3]',1)))
        with tempfile.TemporaryDirectory() as td:
            p=Path(td)/'main.mcf';p.write_text(data,encoding='utf8')
            snapshot=RouteFile(p).snapshot()
            self.assertEqual(snapshot['status'],'saved')
            self.assertEqual(snapshot['unresolved'][0]['id'],'I04LY')
            self.assertTrue(snapshot['points'][2]['gap_before'])
    def test_route_read_only_reloads_and_missing(self):
        with tempfile.TemporaryDirectory() as td:
            p=Path(td)/'main.mcf'; reader=RouteFile(p)
            with patch('navigation.time.monotonic',return_value=10):
                self.assertEqual(reader.snapshot()['status'],'missing')
            initial=config(point('A',0,45,12),point('B',1,46,13))
            p.write_text(initial,encoding='utf8')
            with patch('navigation.time.monotonic',return_value=12):
                self.assertEqual(reader.snapshot()['status'],'saved')
                self.assertEqual(reader.snapshot()['points'][1]['id'],'B')
                self.assertEqual(p.read_text(),initial)
            replacement=config(point('A',0,45,12),point('LONGER',1,46,13))
            p.write_text(replacement,encoding='utf8')
            with patch('navigation.time.monotonic',return_value=14):
                self.assertEqual(reader.snapshot()['points'][1]['id'],'LONGER')
            p.unlink()
            with patch('navigation.time.monotonic',return_value=16):
                self.assertEqual(reader.snapshot()['points'],[])
            self.assertEqual(RouteFile(p,demo=True).snapshot()['status'],'demo')
            self.assertEqual(RouteFile(p,demo=True,disabled=True).snapshot()['status'],'disabled')
if __name__=='__main__': unittest.main()
