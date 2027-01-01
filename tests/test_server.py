import argparse
import json
import math
import socket
import threading
import time
import unittest
import urllib.request
from unittest.mock import patch
from navigation import RouteFile
from server import (Store, FrameDecoder, normalize, distance_bearing, reader_loop, AppServer, Handler, load_pois, demo_loop)

def args(**extra):
    values=dict(heading_convention='math',bank_sign=1,pitch_sign=1,altitude_unit='m',selected_altitude_unit=None,true_heading_convention=None,demo=False,bridge_host='127.0.0.1',bridge_port=12345)
    values.update(extra)
    return argparse.Namespace(**values)

def frame(counter=1,**kw):
    d=dict(schema='aerofly-reader-telemetry',data_valid=1,update_counter=counter,latitude=math.radians(45),longitude=math.radians(270),
           pitch=.1,bank=-.2,true_heading=math.pi/2,magnetic_heading=math.pi/2,
           indicated_airspeed=100,ground_speed=110,vertical_speed=2,altitude=3048,aircraft_name='test')
    d.update(kw);return d

class TestServer(unittest.TestCase):
    def test_units(self):
        f=normalize(frame())
        self.assertAlmostEqual(f['lat'],45);self.assertAlmostEqual(f['lon'],-90)
        self.assertAlmostEqual(f['heading'],0);self.assertAlmostEqual(f['ias'],194.384449,places=5)
        self.assertAlmostEqual(f['vs'],393.700787,places=5)
        self.assertAlmostEqual(f['altitude'],10000)
        self.assertIsNone(f['selected_altitude'])
        self.assertIsNone(f['ap'])
        self.assertAlmostEqual(normalize(frame(), 'compass')['heading'],90)
        self.assertGreater(normalize(frame(),bank_sign=-1)['bank'],0)
    def test_reported_regression(self):
        # User observed 165 degrees instead of 285 on PFD; the map icon
        # had the matching 120-degree counter-clockwise apparent error.
        raw=frame(altitude=5847,height=1500,autopilot_altitude=5486.4,
                  true_heading=math.radians(165),magnetic_heading=math.radians(165),
                  autopilot_heading=math.radians(165),selected_course_1=math.radians(165))
        d=normalize(raw)
        for k in ('heading','heading_true','selected_heading','course1'):
            self.assertAlmostEqual(d[k],285)
        self.assertAlmostEqual(d['altitude'],19183.070866,places=5)
        self.assertAlmostEqual(d['agl'],4921.2598425,places=5)
        self.assertAlmostEqual(d['selected_altitude'],18000)
        # 18,000 actual feet is 5,486.4 m, not 5,847 m.
        self.assertAlmostEqual(normalize(frame(altitude=5486.4))['altitude'],18000)
        self.assertAlmostEqual(normalize(raw,altitude_unit='ft')['altitude'],5847)
        self.assertAlmostEqual(normalize(raw,selected_altitude_unit='ft')['selected_altitude'],5486.4)
        self.assertAlmostEqual(normalize(raw,true_heading_convention='compass')['heading_true'],165)
    def test_nav_frequency_units(self):
        # Regression: 114100000.00 MHz appeared on the ND instead of 114.10.
        d=normalize(frame(nav1_frequency=114_100_000,nav2_frequency=115_800_000))
        self.assertEqual(f"{d['nav1']:.2f}",'114.10')
        self.assertEqual(f"{d['nav2']:.2f}",'115.80')
        d=normalize(frame(nav1_frequency=114.1,nav2_frequency=115.80))
        self.assertEqual(f"{d['nav1']:.2f}",'114.10')
        self.assertEqual(f"{d['nav2']:.2f}",'115.80')
        self.assertIsNone(normalize(frame(nav1_frequency=0))['nav1'])
        self.assertIsNone(normalize(frame())['nav2'])
        self.assertIsNone(normalize(frame(nav1_frequency=float('nan')))['nav1'])
    def test_systems_normalization(self):
        d=normalize(frame(engine_running_1=1,engine_running_2=0,
                          engine_throttle_1=.78,engine_throttle_2=0,
                          throttle=.39,gear=.5,flaps=.25,
                          parking_brake=1,on_ground=0,angle_of_attack=math.radians(4.2)))
        self.assertIs(d['engine_running_1'],True)
        self.assertIs(d['engine_running_2'],False)
        self.assertEqual(d['engine_throttle_1'],.78)
        self.assertEqual(d['engine_throttle_2'],0)
        self.assertEqual(d['throttle'],.39)
        self.assertEqual(d['gear'],.5)
        self.assertEqual(d['flaps'],.25)
        self.assertIs(d['parking_brake'],True)
        self.assertIs(d['on_ground'],False)
        self.assertAlmostEqual(d['angle_of_attack'],4.2)
        d=normalize(frame(gear=1,flaps=0,angle_of_attack=0,parking_brake=False))
        self.assertEqual(d['gear'],1)
        self.assertEqual(d['flaps'],0)
        self.assertEqual(d['angle_of_attack'],0)
        self.assertIs(d['parking_brake'],False)
    def test_systems_unknown_and_invalid(self):
        fields=('engine_running_1','engine_running_2','engine_throttle_1','engine_throttle_2',
                'throttle','gear','flaps','parking_brake','on_ground','angle_of_attack')
        d=normalize(frame())
        for field in fields:
            self.assertIsNone(d[field],field)
        d=normalize(frame(engine_running_1=2,engine_running_2=-1,engine_throttle_1=-.5,
                          engine_throttle_2=1.5,throttle=float('nan'),gear=3,flaps=True,
                          parking_brake=.5,on_ground='1',angle_of_attack=float('inf')))
        for field in fields:
            self.assertIsNone(d[field],field)
        # Numerical noise around the documented 0..1 endpoints is harmless.
        d=normalize(frame(gear=1.0000001,flaps=-.0000001))
        self.assertEqual(d['gear'],1)
        self.assertEqual(d['flaps'],0)
    def test_ground_state_estimate(self):
        # The DLL may report true or 1 in every phase. Neither controls SYS.
        for reported in (True, 1, False, 0, None):
            d=normalize(frame(height=2000,ground_speed=130,on_ground=reported))
            self.assertEqual(d['ground_state_estimate'],'airborne')
            d=normalize(frame(height=2,ground_speed=0,on_ground=reported))
            self.assertEqual(d['ground_state_estimate'],'ground')
        for height, speed, expected in [
            (0,0,'ground'),(20,30,'ground'),(21,10,'low_agl'),
            (5,100,'low_agl'),(50,90,'low_agl'),(51,100,'airborne'),
            (5,None,'low_agl'),(-1,0,None),(None,0,None),
        ]:
            d=normalize(frame(height=height, ground_speed=None if speed is None else speed / (3600 / 1852), on_ground=1),altitude_unit='ft')
            self.assertEqual(d['ground_state_estimate'],expected,(height,speed))
        self.assertIs(normalize(frame(height=2000,on_ground=1))['on_ground'],True)
        self.assertIsNone(normalize(frame(height=float('nan'),on_ground=True))['ground_state_estimate'])
    def test_heading_cardinals(self):
        for angle,expected in [(0,90),(90,0),(180,270),(270,180),(-90,180),(360,90)]:
            d=normalize(frame(true_heading=math.radians(angle)))
            self.assertAlmostEqual(d['heading_true'],expected)
    def test_demo_normalization(self):
        for config in (args(), args(heading_convention='compass',altitude_unit='ft'),
                       args(true_heading_convention='compass',selected_altitude_unit='ft')):
            store=Store(config)
            stop=threading.Event()
            worker=threading.Thread(target=demo_loop,args=(store,stop))
            worker.start()
            try:
                deadline=time.monotonic()+1
                while store.snapshot()['status']!='live' and time.monotonic()<deadline: time.sleep(.01)
                data=store.snapshot()
                self.assertEqual(data['status'],'live')
                self.assertAlmostEqual(data['frame']['altitude'],6500,delta=5)
                self.assertAlmostEqual(data['frame']['selected_altitude'],9000)
                self.assertAlmostEqual(data['frame']['heading_true'],48,delta=.1)
                self.assertAlmostEqual(data['frame']['heading'],45,delta=.1)
                self.assertAlmostEqual(data['frame']['nav1'],112.5)
                self.assertAlmostEqual(data['frame']['nav2'],115.8)
                self.assertIs(data['frame']['engine_running_1'],True)
                self.assertAlmostEqual(data['frame']['engine_throttle_1'],.72,delta=.01)
                self.assertEqual(data['frame']['gear'],0)
                self.assertEqual(data['frame']['ground_state_estimate'],'airborne')
                self.assertEqual(data['frame']['wind_source'],'demo')
                self.assertAlmostEqual(data['frame']['wind_from_mag'],297,delta=.1)
                self.assertEqual(data['frame']['flaps'],.25)
                self.assertAlmostEqual(data['frame']['angle_of_attack'],4.2,delta=.1)
            finally: stop.set();worker.join(timeout=1)
    def test_reject_unknown_schema(self):
        with self.assertRaises(ValueError):normalize({'schema':'other'})
    def test_decoder(self):
        dec=FrameDecoder();self.assertEqual(list(dec.feed(b'{"x":')),[])
        self.assertEqual(list(dec.feed(b'1}\nnotjson\n{"x":2}\n')), [{'x':1},{'x':2}])
        self.assertEqual(list(dec.feed(b'{"x":NaN}\n')),[{'x':None}])
    def test_status_and_track(self):
        store=Store(args())
        with patch('server.time.monotonic',return_value=100):
            store.ingest(frame());self.assertEqual(store.snapshot()['status'],'live')
            self.assertIsNone(store.frame['track'])
        with patch('server.time.monotonic',return_value=101):
            store.ingest(frame(2,longitude=math.radians(270.002)))
            self.assertAlmostEqual(store.frame['track_true'],90,places=1)
        with patch('server.time.monotonic',return_value=104):
            store.ingest(frame(2,longitude=math.radians(270.002)))
            self.assertEqual(store.snapshot()['status'],'stale')
            store.ingest(frame(3,data_valid=0));self.assertEqual(store.snapshot()['status'],'waiting')
    def test_track_smoothing_and_wind_display(self):
        store=Store(args())
        with patch('server.time.monotonic',return_value=100):
            store.ingest(frame(latitude=0,longitude=0,true_heading=math.radians(60),magnetic_heading=math.radians(65)),
                         wind={'wind_speed':20,'wind_from_true':270},wind_status='shared_memory')
            self.assertEqual(store.frame['wind_from_mag'],265)
            self.assertEqual(store.frame['wind_speed'],20)
        with patch('server.time.monotonic',return_value=100.3):
            store.ingest(frame(2,latitude=math.radians(.001),longitude=0))
            self.assertIsNone(store.frame['track'])
        with patch('server.time.monotonic',return_value=101):
            store.ingest(frame(3,latitude=math.radians(.002),longitude=0))
            self.assertAlmostEqual(store.frame['track'],0)
            self.assertIsNone(store.frame['wind_speed'])
        with patch('server.time.monotonic',return_value=102):
            store.ingest(frame(4,latitude=math.radians(.004),longitude=math.radians(.001)))
            self.assertGreater(store.frame['track'],0)
            self.assertLess(store.frame['track'],20)  # raw bearing ~=27°
        with patch('server.time.monotonic',return_value=103):
            store.ingest(frame(5,latitude=math.radians(.004),longitude=math.radians(.001),ground_speed=0))
            self.assertIsNone(store.frame['track'])
        with patch('server.time.monotonic',return_value=106):
            store.ingest(frame(6,latitude=math.radians(.005),longitude=math.radians(.002)))
            self.assertIsNone(store.frame['track'])
    def test_dateline(self):
        dist,heading=distance_bearing(0,179.9,0,-179.9)
        self.assertAlmostEqual(dist,12,delta=.1);self.assertAlmostEqual(heading,90)
    def test_pois(self):
        self.assertTrue(any(x['id']=='LIPZ' for x in load_pois()))
    def test_loopback_end_to_end(self):
        with socket.socket() as sim:
            sim.bind(('127.0.0.1',0));sim.listen(1)
            store=Store(args(bridge_port=sim.getsockname()[1]));stop=threading.Event()
            worker=threading.Thread(target=reader_loop,args=(store,stop),daemon=True);worker.start()
            peer,_=sim.accept()
            with peer:
                payload=json.dumps(frame(engine_running_1=1,engine_throttle_1=.78,gear=.5,flaps=.25)).encode()+b'\n'
                peer.sendall(payload[:31]);peer.sendall(payload[31:])
                deadline=time.monotonic()+2
                while store.snapshot()['status']!='live' and time.monotonic()<deadline: time.sleep(.02)
                self.assertEqual(store.snapshot()['status'],'live')
                api=AppServer(('127.0.0.1',0),Handler)
                api.store=store;api.stop=stop;api.poi_bytes=b'[]';api.route=RouteFile(demo=True)
                runner=threading.Thread(target=api.serve_forever,daemon=True);runner.start()
                url=f'http://127.0.0.1:{api.server_port}'
                try:
                    with urllib.request.urlopen(url+'/?view=pfd') as r: self.assertIn(b'Primary flight display',r.read())
                    with urllib.request.urlopen(url+'/api/state') as r:
                        state=json.load(r)
                        self.assertEqual(state['status'],'live')
                        self.assertEqual(state['frame']['engine_throttle_1'],.78)
                        self.assertEqual(state['frame']['gear'],.5)
                        self.assertIs(state['frame']['engine_running_1'],True)
                    with urllib.request.urlopen(url+'/?view=sys') as r:
                        self.assertIn(b'Systems display',r.read())
                    with urllib.request.urlopen(url+'/api/events') as r: self.assertEqual(json.loads(r.readline()[6:])['status'],'live')
                    with urllib.request.urlopen(url+'/api/route') as r:
                        plan=json.load(r);self.assertEqual(plan['status'],'demo');self.assertEqual(len(plan['points']),4)
                    with urllib.request.urlopen(url+'/api/snapshot.json') as r:
                        diagnostic=json.load(r)
                        self.assertEqual(diagnostic['raw']['schema'],'aerofly-reader-telemetry')
                        self.assertEqual(diagnostic['route']['status'],'demo')
                finally:
                    stop.set();api.shutdown();api.server_close()
            worker.join(timeout=2)
if __name__=='__main__':unittest.main()
