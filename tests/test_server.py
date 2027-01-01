import argparse
import json
import math
import socket
import threading
import time
import unittest
import urllib.request
from unittest.mock import patch
from server import (Store, FrameDecoder, normalize, distance_bearing, reader_loop, AppServer, Handler, load_pois)

def args(**extra):
    values=dict(heading_convention='compass',bank_sign=1,pitch_sign=1,demo=False,bridge_host='127.0.0.1',bridge_port=12345)
    values.update(extra)
    return argparse.Namespace(**values)

def frame(counter=1,**kw):
    d=dict(schema='aerofly-reader-telemetry',data_valid=1,update_counter=counter,latitude=math.radians(45),longitude=math.radians(270),
           pitch=.1,bank=-.2,true_heading=math.pi/2,magnetic_heading=math.pi/2,
           indicated_airspeed=100,ground_speed=110,vertical_speed=2,altitude=10000,aircraft_name='test')
    d.update(kw);return d

class TestServer(unittest.TestCase):
    def test_units(self):
        f=normalize(frame())
        self.assertAlmostEqual(f['lat'],45);self.assertAlmostEqual(f['lon'],-90)
        self.assertAlmostEqual(f['heading'],90);self.assertAlmostEqual(f['ias'],194.384449,places=5)
        self.assertAlmostEqual(f['vs'],393.700787,places=5)
        self.assertEqual(f['altitude'],10000)
        self.assertIsNone(f['selected_altitude'])
        self.assertIsNone(f['ap'])
        self.assertAlmostEqual(normalize(frame(), 'math')['heading'],0)
        self.assertGreater(normalize(frame(),bank_sign=-1)['bank'],0)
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
                payload=json.dumps(frame()).encode()+b'\n'
                peer.sendall(payload[:31]);peer.sendall(payload[31:])
                deadline=time.monotonic()+2
                while store.snapshot()['status']!='live' and time.monotonic()<deadline: time.sleep(.02)
                self.assertEqual(store.snapshot()['status'],'live')
                api=AppServer(('127.0.0.1',0),Handler)
                api.store=store;api.stop=stop;api.poi_bytes=b'[]'
                runner=threading.Thread(target=api.serve_forever,daemon=True);runner.start()
                url=f'http://127.0.0.1:{api.server_port}'
                try:
                    with urllib.request.urlopen(url+'/?view=pfd') as r: self.assertIn(b'Primary flight display',r.read())
                    with urllib.request.urlopen(url+'/api/state') as r: self.assertEqual(json.load(r)['status'],'live')
                    with urllib.request.urlopen(url+'/api/events') as r: self.assertEqual(json.loads(r.readline()[6:])['status'],'live')
                    with urllib.request.urlopen(url+'/api/snapshot.json') as r: self.assertEqual(json.load(r)['raw']['schema'],'aerofly-reader-telemetry')
                finally:
                    stop.set();api.shutdown();api.server_close()
            worker.join(timeout=2)
if __name__=='__main__':unittest.main()
