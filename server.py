#!/usr/bin/env python3
"""Read-only AeroflyReader TCP -> browser instrument server, standard library only."""
import argparse
import json
import math
import socket
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse
import csv
from navigation import SharedWind, RouteFile, smooth_bearing

ROOT = Path(__file__).resolve().parent
KNOTS = 3600 / 1852
FEET_PER_METRE = 1 / 0.3048
FPM = 60 * FEET_PER_METRE
VERSION = "0.3.0-alpha3"
MAX_FRAME = 1_000_000

def num(value):
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) else None

def converted(value, factor=1):
    v = num(value)
    return v * factor if v is not None else None

def nav_frequency_mhz(value):
    # AeroflyReader transmits native Hz in the tested DLL, although its
    # documentation describes MHz. Accept already-converted MHz as well.
    v = num(value)
    if v is None or v <= 0:
        return None
    return v / 1_000_000 if v >= 1_000_000 else v

def ratio(value):
    """Documented 0..1 position; do not guess units or turn absence into zero."""
    v = num(value)
    if v is None or v < -1e-6 or v > 1+1e-6:
        return None
    return min(1.0,max(0.0,v))

def deg(value, wrap=False):
    v = converted(value, 180 / math.pi)
    return v % 360 if v is not None and wrap else v

def heading(value, convention):
    v = deg(value)
    return None if v is None else (90-v if convention == 'math' else v) % 360

def distance_bearing(lat1, lon1, lat2, lon2):
    a, b = math.radians(lat1), math.radians(lat2)
    d = math.radians((lon2-lon1+180)%360-180)
    h = math.sin((b-a)/2)**2 + math.cos(a)*math.cos(b)*math.sin(d/2)**2
    distance = 3440.065 * 2*math.asin(math.sqrt(min(1,max(0,h))))
    bearing = math.degrees(math.atan2(math.sin(d)*math.cos(b), math.cos(a)*math.sin(b)-math.sin(a)*math.cos(b)*math.cos(d)))%360
    return distance, bearing

def estimate_ground_state(agl, gs):
    """Conservative indication in feet/knots, not a weight-on-wheels sensor."""
    if agl is None or not math.isfinite(agl) or agl < 0:
        return None
    if agl > 50:
        return 'airborne'
    if agl <= 20 and gs is not None and math.isfinite(gs) and 0 <= gs <= 30:
        return 'ground'
    return 'low_agl'

def normalize(raw, convention='math', bank_sign=1, pitch_sign=1, *,
              altitude_unit='m', selected_altitude_unit=None, true_heading_convention=None):
    """Only documented flat AeroflyReader fields; absence stays null."""
    if raw.get('schema') != 'aerofly-reader-telemetry':
        raise ValueError('Expected aerofly-reader-telemetry (AeroflyReader.dll); received '+str(raw.get('schema','no schema')))
    lat, lon = deg(raw.get('latitude')), deg(raw.get('longitude'))
    if lat is not None and not -90 <= lat <= 90: lat = None
    if lon is not None: lon = (lon+180)%360-180
    # The Reader's docs say feet and navigation angles; field observations
    # confirm math angles and suggest native metres for the tested DLL.
    # All presentation layers consume the same normalized navigation values.
    altitude_factor = FEET_PER_METRE if altitude_unit == 'm' else 1
    selected_factor = FEET_PER_METRE if (selected_altitude_unit or altitude_unit) == 'm' else 1
    true_h = heading(raw.get('true_heading'), true_heading_convention or convention)
    mag_h = heading(raw.get('magnetic_heading'), convention)
    agl = converted(raw.get('height'), altitude_factor)
    gs = converted(raw.get('ground_speed'), KNOTS)
    def flag(k):
        v=raw.get(k)
        return bool(v) if isinstance(v,(bool,int,float)) and v in (0,1) else None
    return dict(
        aircraft=str(raw.get('aircraft_name') or 'Unknown aircraft')[:100],
        valid=flag('data_valid') is True, lat=lat, lon=lon,
        pitch=converted(raw.get('pitch'), 180/math.pi*pitch_sign),
        bank=converted(raw.get('bank'), 180/math.pi*bank_sign),
        heading=mag_h, heading_true=true_h, ias=converted(raw.get('indicated_airspeed'),KNOTS),
        gs=gs, vs=converted(raw.get('vertical_speed'),FPM),
        altitude=converted(raw.get('altitude'),altitude_factor), agl=agl, mach=num(raw.get('mach_number')),
        # Observed stuck at raw zero on the tested DLL; diagnostics only.
        ap=flag('autopilot_master'), selected_heading=heading(raw.get('autopilot_heading'),convention),
        selected_altitude=converted(raw.get('autopilot_altitude'),selected_factor),
        nav1=nav_frequency_mhz(raw.get('nav1_frequency')), nav2=nav_frequency_mhz(raw.get('nav2_frequency')),
        course1=heading(raw.get('selected_course_1'),convention),
        course2=heading(raw.get('selected_course_2'),convention),
        nearest=str(raw.get('nearest_airport_id') or '')[:32],
        # Reader reported on_ground=1 both in flight and on the ground.
        # Keep the original normalized flag for diagnostic compatibility only.
        on_ground=flag('on_ground'), ground_state_estimate=estimate_ground_state(agl, gs),
        hz=num(raw.get('update_hz')),
        # Only Reader's documented fields. Engine flags are not engine-count
        # information, and gear is a global position, not per-leg locks.
        engine_running_1=flag('engine_running_1'),
        engine_running_2=flag('engine_running_2'),
        engine_throttle_1=ratio(raw.get('engine_throttle_1')),
        engine_throttle_2=ratio(raw.get('engine_throttle_2')),
        throttle=ratio(raw.get('throttle')),
        gear=ratio(raw.get('gear')),
        flaps=ratio(raw.get('flaps')),
        parking_brake=flag('parking_brake'),
        angle_of_attack=deg(raw.get('angle_of_attack')),
        **{k:converted(raw.get(k),KNOTS) for k in ('vs0','vs1','vfe','vno','vne')}
    )

class FrameDecoder:
    def __init__(self): self.buffer=bytearray()
    def feed(self, chunk):
        self.buffer.extend(chunk)
        lines=self.buffer.split(b'\n')
        self.buffer=bytearray(lines.pop())
        if len(self.buffer)>MAX_FRAME: raise ValueError('Frame exceeds limit')
        for line in lines:
            if len(line)>MAX_FRAME: continue
            try:
                raw=json.loads(line,parse_constant=lambda _: None)
                if isinstance(raw,dict): yield raw
            except (ValueError,UnicodeError): continue

class Store:
    def __init__(self, args):
        self.args=args; self.lock=threading.Lock()
        self.frame={}; self.raw={}; self.last=0; self.status='waiting'; self.detail='Waiting for AeroflyReader'
        self.anchor=None; self.track=None; self.track_time=0; self.counter=None; self.aircraft=None
    def state(self,status,detail):
        with self.lock:
            self.status=status; self.detail=detail
            if status!='live':
                self.anchor=None; self.track=None; self.counter=None; self.track_time=0
    def ingest(self,raw,wind=None,wind_status="unavailable"):
        try: d=normalize(raw,self.args.heading_convention,self.args.bank_sign,self.args.pitch_sign,
                         altitude_unit=self.args.altitude_unit,
                         selected_altitude_unit=self.args.selected_altitude_unit,
                         true_heading_convention=self.args.true_heading_convention)
        except ValueError as ex:
            self.state('schema',str(ex)); return
        now=time.monotonic()
        with self.lock:
            self.raw=raw
            if not d['valid']:
                self.status='waiting'; self.detail='Bridge data_valid=0'; self.anchor=None; self.track=None; self.track_time=0
                return
            counter=raw.get('update_counter')
            if counter is not None and counter==self.counter and d['aircraft']==self.aircraft: return
            self.counter=counter
            if self.aircraft!=d['aircraft'] or (self.last and now-self.last>2):
                self.anchor=None; self.track=None; self.track_time=0
            self.aircraft=d['aircraft']
            if (d['gs'] or 0)<2 or d['lat'] is None or d['lon'] is None:
                self.anchor=None; self.track=None; self.track_time=0
            elif self.anchor is None:
                self.anchor=(d['lat'],d['lon'],now)
            else:
                la,lo,t=self.anchor
                dist,brg=distance_bearing(la,lo,d['lat'],d['lon'])
                elapsed=now-t
                if dist > 2 and elapsed<4:
                    self.track=None; self.track_time=0; self.anchor=(d['lat'],d['lon'],now)
                elif elapsed>=1 and dist>=.008:
                    self.track=smooth_bearing(self.track,brg,now-self.track_time)
                    self.track_time=now; self.anchor=(d['lat'],d['lon'],now)
                elif elapsed>5:
                    self.track=None; self.track_time=0; self.anchor=(d['lat'],d['lon'],now)
            if now-self.track_time>5: self.track=None
            d['track_true']=self.track
            d['track']=None if self.track is None or d['heading'] is None or d['heading_true'] is None else (self.track+d['heading']-d['heading_true'])%360
            d['wind_speed']=wind.get('wind_speed') if wind else None
            d['wind_from_true']=wind.get('wind_from_true') if wind else None
            d['wind_from_mag']=None if d['wind_from_true'] is None or d['heading'] is None or d['heading_true'] is None else (d['wind_from_true']+d['heading']-d['heading_true'])%360
            d['wind_source']=wind_status
            self.frame=d; self.last=now; self.status='live'; self.detail='AeroflyReader TCP'
    def snapshot(self):
        with self.lock:
            age=time.monotonic()-self.last if self.last else None
            status=self.status
            detail=self.detail
            if status=='live' and (age is None or age>2):
                status='stale'; detail='No new valid frames'
            return dict(status=status,detail=detail,age=age, demo=self.args.demo,
                        frame=self.frame, convention=self.args.heading_convention, version=VERSION,
                        true_heading_convention=self.args.true_heading_convention or self.args.heading_convention,
                        altitude_unit=self.args.altitude_unit,
                        selected_altitude_unit=self.args.selected_altitude_unit or self.args.altitude_unit)
    def diagnostic(self):
        # Snapshot and raw frames copied on the same lock only when requested.
        result=self.snapshot()
        with self.lock: result['raw']=self.raw
        return result

def reader_loop(store,stop):
    args=store.args
    local=args.bridge_host in ('127.0.0.1','localhost','::1')
    wind_reader=SharedWind(enabled=local and not getattr(args,'no_wind',False))
    try:
        while not stop.is_set():
            try:
                store.state('waiting',f'Connecting to {args.bridge_host}:{args.bridge_port}')
                with socket.create_connection((args.bridge_host,args.bridge_port),timeout=3) as sock:
                    sock.settimeout(3)
                    decoder=FrameDecoder()
                    store.state('waiting','TCP connected; waiting for telemetry')
                    while not stop.is_set():
                        chunk=sock.recv(65536)
                        if not chunk: raise ConnectionError('Bridge disconnected')
                        for raw in decoder.feed(chunk):
                            wind=wind_reader.read(raw) if raw.get('data_valid') in (True,1) and raw.get('schema')=='aerofly-reader-telemetry' else None
                            store.ingest(raw,wind=wind,wind_status=wind_reader.reason)
            except (OSError,ValueError) as ex: store.state('offline',str(ex))
            finally: wind_reader.close()
            stop.wait(1.0)
    finally: wind_reader.close()

def demo_loop(store,stop):
    start=time.monotonic(); counter=0
    while not stop.is_set():
        t=time.monotonic()-start; counter+=1
        # Synthetic data, never mixed with live telemetry.
        def h(degrees, convention=None):
            return math.radians(90-degrees if (convention or store.args.heading_convention)=='math' else degrees)
        def altitude(feet, unit):
            return feet / FEET_PER_METRE if unit=='m' else feet
        alt_unit=store.args.altitude_unit
        sel_unit=store.args.selected_altitude_unit or alt_unit
        raw=dict(schema='aerofly-reader-telemetry',version='DEMO',data_valid=1,update_counter=counter,update_hz=30,
                 aircraft_name='DEMO • training jet',latitude=math.radians(45.52+t*.00035),
                 longitude=math.radians(12.32+t*.00055),altitude=altitude(6500+280*math.sin(t/12),alt_unit),
                 height=altitude(6300+280*math.sin(t/12),alt_unit),pitch=math.radians(3+2*math.sin(t/5))/store.args.pitch_sign,
                 bank=math.radians(12*math.sin(t/7))/store.args.bank_sign, true_heading=h(48+3*math.sin(t/8),store.args.true_heading_convention),
                 magnetic_heading=h(45+3*math.sin(t/8)),indicated_airspeed=(218+4*math.sin(t/8))/KNOTS,
                 ground_speed=250/KNOTS,vertical_speed=1400*math.cos(t/12)/FPM,mach_number=.39,
                 autopilot_master=1,autopilot_heading=h(65),autopilot_altitude=altitude(9000,sel_unit),
                 nav1_frequency=112_500_000,nav2_frequency=115_800_000,selected_course_1=h(42),
                 nearest_airport_id='LIPZ',on_ground=0,
                 engine_running_1=1,engine_running_2=1,
                 engine_throttle_1=.72+.08*math.sin(t/6),engine_throttle_2=.71+.08*math.sin(t/6),
                 throttle=.715+.08*math.sin(t/6),gear=0,flaps=.25,parking_brake=0,
                 angle_of_attack=math.radians(4.2+.8*math.sin(t/5)))
        store.ingest(raw,wind=dict(wind_speed=18+2*math.sin(t/15),wind_from_true=300),wind_status="demo"); stop.wait(1/30)

def load_pois():
    points=[]
    for name in ('seed_pois.csv','airports.csv','navaids.csv','custom_pois.csv'):
        path=ROOT/'data'/name
        if not path.exists(): continue
        with path.open(encoding='utf-8-sig',newline='') as f:
            for r in csv.DictReader(f):
                try:
                    lat=float(r['latitude_deg']); lon=float(r['longitude_deg'])
                    if not (-90<=lat<=90 and -180<=lon<=180): continue
                    kind=r.get('type','poi')
                    if name=='airports.csv' and kind not in ('large_airport','medium_airport','small_airport'): continue
                    if name=='navaids.csv' and 'VOR' not in kind.upper() and 'NDB' not in kind.upper() and 'DME' not in kind.upper(): continue
                    ident=(r.get('ident') or r.get('name') or '')[:32]
                    if not ident: continue
                    points.append(dict(id=ident,name=(r.get('name') or ident)[:128],kind=kind,lat=lat,lon=lon,
                                       freq=r.get('frequency_khz') or ''))
                except (KeyError,ValueError,TypeError): continue
    # Prefer the world database over the sample where both have the same location.
    dedup={(p['id'],round(p['lat'],3),round(p['lon'],3)):p for p in points}
    return list(dedup.values())

class AppServer(ThreadingHTTPServer):
    daemon_threads=True
    allow_reuse_address=True

class Handler(BaseHTTPRequestHandler):
    protocol_version='HTTP/1.1'
    def log_message(self,*args): pass
    def reply(self, body, content_type='application/json; charset=utf-8', extra=None):
        self.send_response(200); self.send_header('Content-Type',content_type)
        self.send_header('Content-Length',str(len(body))); self.send_header('Cache-Control','no-store')
        if extra:
            for k,v in extra.items(): self.send_header(k,v)
        self.end_headers(); self.wfile.write(body)
    def json(self,data,extra=None):
        self.reply(json.dumps(data,ensure_ascii=False,allow_nan=False).encode(),extra=extra)
    def do_GET(self):
        path=urlparse(self.path).path
        if path=='/api/state':
            return self.json(self.server.store.snapshot())
        if path in ('/api/diagnostic','/api/snapshot.json'):
            result=self.server.store.diagnostic()
            if hasattr(self.server,'route'): result['route']=self.server.route.snapshot()
            return self.json(result,{'Content-Disposition':'attachment; filename="aerofly-telemetry.json"'} if path=='/api/snapshot.json' else None)
        if path=='/api/route':
            return self.json(self.server.route.snapshot() if hasattr(self.server,'route') else {'status':'disabled','points':[]})
        if path=='/api/pois':
            return self.reply(self.server.poi_bytes)
        if path=='/api/events':
            self.send_response(200); self.send_header('Content-Type','text/event-stream; charset=utf-8')
            self.send_header('Cache-Control','no-cache'); self.send_header('Connection','close'); self.end_headers()
            self.close_connection=True
            try:
                while not self.server.stop.is_set():
                    body=json.dumps(self.server.store.snapshot(),ensure_ascii=False,allow_nan=False)
                    self.wfile.write(('data: '+body+'\n\n').encode()); self.wfile.flush()
                    self.server.stop.wait(1/30)
            except (OSError,ConnectionError): pass
            return
        files={'/':('index.html','text/html'),'/index.html':('index.html','text/html'),
               '/app.js':('app.js','text/javascript'),'/style.css':('style.css','text/css')}
        if path in files:
            name,mime=files[path]; return self.reply((ROOT/'web'/name).read_bytes(),mime+'; charset=utf-8')
        self.send_error(404)

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host',default='127.0.0.1',help='HTTP bind address; use 0.0.0.0 only on trusted LAN')
    parser.add_argument('--port',type=int,default=8090)
    parser.add_argument('--bridge-host',default='127.0.0.1')
    parser.add_argument('--bridge-port',type=int,default=12345)
    parser.add_argument('--heading-convention',choices=['compass','math'],default='math',
                        help='Raw angular convention, default: math (CCW from east)')
    parser.add_argument('--true-heading-convention',choices=['compass','math'],
                        help='Optional independent true-heading convention; defaults to --heading-convention')
    parser.add_argument('--altitude-unit',choices=['m','ft'],default='m',
                        help='Raw altitude and height units, default: metres')
    parser.add_argument('--selected-altitude-unit',choices=['m','ft'],
                        help='Optional independent AP selected altitude unit; defaults to --altitude-unit')
    parser.add_argument('--bank-sign',type=int,choices=[-1,1],default=1)
    parser.add_argument('--pitch-sign',type=int,choices=[-1,1],default=1)
    parser.add_argument('--route-file',type=Path,help='Read-only path to Aerofly FS 4 main.mcf (default: Windows Documents)')
    parser.add_argument('--no-route',action='store_true',help='Disable saved-flight-plan overlay')
    parser.add_argument('--no-wind',action='store_true',help='Disable supplemental shared-memory wind reader')
    parser.add_argument('--demo',action='store_true')
    parser.add_argument('--no-browser',action='store_true')
    args=parser.parse_args()
    store=Store(args); stop=threading.Event()
    server=AppServer((args.host,args.port),Handler); server.store=store; server.stop=stop
    server.route=RouteFile(args.route_file,demo=args.demo,disabled=args.no_route or (not args.demo and not args.route_file and args.bridge_host not in ('127.0.0.1','localhost','::1')))
    pois=load_pois(); server.poi_bytes=json.dumps(pois,ensure_ascii=False,separators=(',',':')).encode()
    thread=threading.Thread(target=demo_loop if args.demo else reader_loop,args=(store,stop),daemon=True); thread.start()
    url=f'http://127.0.0.1:{args.port}/'
    print(f'Aerofly External Instruments {VERSION} | {"DEMO" if args.demo else "LIVE"} | {len(pois)} POIs\n{url}',flush=True)
    if not args.no_browser: threading.Timer(.3,lambda:webbrowser.open(url)).start()
    try: server.serve_forever()
    except KeyboardInterrupt: pass
    finally: stop.set(); server.server_close()
if __name__=='__main__': main()
