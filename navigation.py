"""Read-only navigation supplements. No simulator commands or external packages."""
import math
import os
import re
import struct
import sys
import threading
import time
from pathlib import Path

KNOTS = 3600 / 1852
EARTH_NM = 3440.065
WIND_MAPPING = "AeroflyReaderData"
WIND_BYTES = 216
MAX_CONFIG_BYTES = 8 * 1024 * 1024
MAX_WAYPOINTS = 500

def finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)

def angle_delta(a, b):
    return (a - b + 180) % 360 - 180

def smooth_bearing(previous, current, dt, tau=1.5):
    """Shortest-path circular exponential filter (359 to 1 goes through north)."""
    return current % 360 if previous is None else (previous + (1 - math.exp(-max(0, dt) / tau)) * angle_delta(current, previous)) % 360

def wind_from_ecef(lat, lon, xyz):
    """Project Reader ECEF wind velocity and return meteorological FROM bearing.

    Live v1.1.0 telemetry points TO (256° vs cockpit 077°).
    Reverse the horizontal bearing once, at the source.
    """
    if not (finite(lat) and finite(lon) and -90 <= lat <= 90 and len(xyz) == 3 and all(finite(v) for v in xyz)):
        return None
    x, y, z = xyz
    if math.hypot(x, y, z) > 200:  # Reject corrupt/obviously incompatible layouts.
        return None
    a, b = math.radians(lat), math.radians(lon)
    east = -math.sin(b)*x + math.cos(b)*y
    north = -math.sin(a)*math.cos(b)*x - math.sin(a)*math.sin(b)*y + math.cos(a)*z
    speed = math.hypot(east, north)
    return dict(wind_speed=speed*KNOTS,
                wind_from_true=(math.degrees(math.atan2(east, north)) + 180) % 360 if speed >= .1 else None)

def decode_wind(sample, raw):
    """Accept the published v1.1.0 shared-memory layout only when it matches TCP."""
    if len(sample) != WIND_BYTES or raw.get('version') != '1.1.0':
        return None
    _, valid, counter = struct.unpack_from('<QII', sample, 0)
    lat, lon, altitude = struct.unpack_from('<ddd', sample, 16)
    tcp_counter = raw.get('update_counter')
    tcp_lat, tcp_lon, tcp_alt = (raw.get(k) for k in ('latitude','longitude','altitude'))
    if valid != 1 or not isinstance(tcp_counter, int) or isinstance(tcp_counter, bool):
        return None
    if not all(finite(v) for v in (lat, lon, altitude, tcp_lat, tcp_lon, tcp_alt)):
        return None
    # The TCP sender and mapping can be a few frames apart. Reject a different
    # session/aircraft, stale data, or mismatching memory layout without guessing.
    offset = (counter - tcp_counter + 2**31) % 2**32 - 2**31
    if abs(offset) > 100 or abs(lat-tcp_lat) > math.radians(.02) or abs(angle_delta(math.degrees(lon), math.degrees(tcp_lon))) > .03 or abs(altitude-tcp_alt) > 300:
        return None
    return wind_from_ecef(math.degrees(lat), math.degrees(lon), struct.unpack_from('<ddd', sample, 192))

class SharedWind:
    """Open *existing* Windows mapping read-only; never create or write it.

    ABI offsets: AeroflyReader v1.1.0, confirmed in afs4-xcsoar-integration
    (MIT), by jlgabriel. Implementation uses explicit Win32 pointer signatures.
    """
    def __init__(self, enabled=True):
        self.enabled = enabled and sys.platform == 'win32'
        self.reason = 'not_windows' if enabled and sys.platform != 'win32' else 'disabled'
        self.handle = self.ptr = None
        self.retry_at = 0
        self.last_counter = None
        self.counter_time = 0
        self.kernel = None

    def close(self):
        if self.ptr:
            self.kernel.UnmapViewOfFile(self.ptr)
        if self.handle:
            self.kernel.CloseHandle(self.handle)
        self.ptr = self.handle = None
        self.last_counter = None
        self.counter_time = 0

    def _open(self):
        import ctypes
        from ctypes import wintypes
        k = ctypes.WinDLL("kernel32", use_last_error=True)
        k.OpenFileMappingW.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR]
        k.OpenFileMappingW.restype = wintypes.HANDLE
        k.MapViewOfFile.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, ctypes.c_size_t]
        k.MapViewOfFile.restype = ctypes.c_void_p
        k.UnmapViewOfFile.argtypes = [ctypes.c_void_p]
        k.UnmapViewOfFile.restype = wintypes.BOOL
        k.CloseHandle.argtypes = [wintypes.HANDLE]
        k.CloseHandle.restype = wintypes.BOOL
        self.kernel = k
        self.handle = k.OpenFileMappingW(0x0004, False, WIND_MAPPING)
        if not self.handle:
            self.reason = 'mapping_not_found'
            return False
        self.ptr = k.MapViewOfFile(self.handle, 0x0004, 0, 0, WIND_BYTES)
        if not self.ptr:
            self.close()
            self.reason = 'mapping_unreadable'
            return False
        return True

    def read(self, raw):
        if not self.enabled:
            return None
        if raw.get('version') != '1.1.0':
            self.reason = 'unsupported_reader_version'
            return None
        now = time.monotonic()
        try:
            if not self.ptr:
                if now < self.retry_at:
                    return None
                self.retry_at = now + 2
                if not self._open():
                    return None
            import ctypes
            data = ctypes.string_at(self.ptr, WIND_BYTES)
            # Guard against a concurrent writer changing the record mid-copy.
            if data[:16] != ctypes.string_at(self.ptr, 16):
                self.reason = 'frame_changed'
                return None
            counter = struct.unpack_from('<I', data, 12)[0]
            if counter != self.last_counter:
                self.last_counter, self.counter_time = counter, now
            elif now - self.counter_time > 2:
                self.close()
                self.reason = 'stale_mapping'
                return None
            result = decode_wind(data, raw)
            self.reason = 'shared_memory' if result is not None else 'frame_mismatch'
            if result is None and self.reason == 'frame_mismatch' and now >= self.retry_at:
                # A new simulator instance may have replaced the mapping.
                self.close()
                self.retry_at = now + 1
            return result
        except (OSError, ValueError, AttributeError, struct.error):
            self.close()
            self.retry_at = now + 2
            self.reason = 'mapping_error'
            return None

def ecef_to_geo(x, y, z):
    """WGS84 geodetic lat/lon for global Cartesian Aerofly waypoint positions."""
    if not all(finite(v) for v in (x,y,z)) or not 6_000_000 <= math.hypot(x,y,z) <= 7_000_000:
        raise ValueError('Unrecognized waypoint Position coordinates')
    a, b = 6378137.0, 6356752.314245
    p = math.hypot(x,y)
    if p < 1e-6:
        return (90.0 if z >= 0 else -90.0, 0.0)
    e2, ep2 = 1-b*b/(a*a), (a*a-b*b)/(b*b)
    theta = math.atan2(z*a, p*b)
    lat = math.atan2(z+ep2*b*math.sin(theta)**3, p-e2*a*math.cos(theta)**3)
    return math.degrees(lat), math.degrees(math.atan2(y,x))

# Aerofly's text notation has angle-bracket nodes, with three bracket fields:
# a leaf ends with >, a group has child nodes then its own closing >.
_TOKEN = re.compile(r'<\s*\[([^\]\r\n]*)\]\s*\[([^\]\r\n]*)\]\s*\[([^\]\r\n]*)\]\s*(>)?|>')
def parse_mcf_plan(content):
    """Parse the saved route, retaining unresolved procedure references.

    Some records (e.g. tmnav_route_approach) contain Position 0 0 0 because
    they name a procedure rather than an actual point. Keep a gap flag for
    the next valid point so direct approximations can be drawn differently.
    """
    stack, routes = [], []
    active = None
    for m in _TOKEN.finditer(content):
        if m.group(1) is None:
            if not stack:
                continue
            node = stack.pop()
            if active is not None:
                if node is active:
                    routes.append(active['points'])
                    active = None
                elif (node['type'].startswith('tmnav_route_') and 'position' in node['fields']
                      and stack and (stack[-1] is active or stack[-1]['key'].lower() == 'ways')):
                    # In the real MCF the route records are direct children of
                    # Ways. Ignore nested procedure Modifications.
                    f = node['fields']
                    ident = f.get('identifier','').strip() or node['key'].strip()
                    pos = f['position'].split()
                    if len(pos) != 3:
                        raise ValueError('Incomplete route waypoint')
                    xyz=tuple(map(float,pos))
                    index = int(node['value']) if node['value'].isdigit() else None
                    if xyz == (0.0,0.0,0.0):
                        # The user's I04LY approach has exactly this placeholder.
                        # Ignore its geometry but keep its identity.
                        record=dict(id=(ident or 'UNNAMED')[:24],kind=node['type'],reason='no_coordinates')
                    else:
                        if not ident:
                            raise ValueError('Incomplete route waypoint')
                        lat, lon = ecef_to_geo(*xyz)
                        record=dict(id=ident[:24],lat=lat,lon=lon)
                    active['points'].append((index,record))
                    if len(active['points']) > MAX_WAYPOINTS:
                        raise ValueError('Route exceeds waypoint limit')
            continue
        kind, key, value, leaf = m.groups()
        kind, key, value = kind.strip().lower(), key.strip(), value.strip()
        if leaf:
            if active is not None and stack and key.lower() in ('identifier','position'):
                stack[-1]['fields'][key.lower()] = value
        else:
            node=dict(type=kind,key=key,value=value,fields={})
            if len(stack) >= 128:
                raise ValueError('Configuration nesting limit')
            stack.append(node)
            if active is None and (kind == 'tmnav_route' or (key.lower() == 'route' and kind.startswith('tmnav_'))):
                active=node
                active['points']=[]
    if active is not None:
        raise ValueError('Incomplete route subtree')
    nonempty = [r for r in routes if r]
    if len(nonempty) > 1:
        raise ValueError('Multiple saved route groups; cannot choose safely')
    if not nonempty:
        return {'points':[], 'unresolved':[]}
    entries=nonempty[0]
    indices=[i for i,_ in entries]
    if all(i is not None for i in indices) and len(set(indices)) == len(indices):
        entries=sorted(entries,key=lambda p:p[0])
    points,unresolved=[],[]
    pending_gap=False
    for index,p in entries:
        if 'reason' in p:
            unresolved.append({**p,'index':index})
            pending_gap=True
            continue
        if points and abs(points[-1]['lat']-p['lat'])<1e-7 and abs(angle_delta(points[-1]['lon'],p['lon']))<1e-7:
            continue
        if pending_gap and points:
            p={**p,'gap_before':True}
        pending_gap=False
        points.append(p)
    return {'points':points,'unresolved':unresolved}

def parse_mcf_route(content):
    """Compatibility helper returning just the resolved waypoint list."""
    return parse_mcf_plan(content)['points']

def default_route_file():
    """Windows Documents location, including redirected OneDrive/Known Folder."""
    if sys.platform == 'win32':
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders') as k:
                docs, _ = winreg.QueryValueEx(k,'Personal')
            return Path(os.path.expandvars(docs))/'Aerofly FS 4'/'main.mcf'
        except (OSError, ImportError, TypeError):
            pass
    return Path.home()/'Documents'/'Aerofly FS 4'/'main.mcf'

class RouteFile:
    """Cache only parsed route points, re-read on file changes; never write MCF."""
    def __init__(self,path=None,*,demo=False,disabled=False):
        self.path=Path(path).expanduser() if path else default_route_file()
        self.demo=demo
        self.disabled=disabled
        self.lock=threading.Lock()
        self.signature=None
        self.data={'status':'missing','points':[],'source':'main.mcf'}
        self.checked=-math.inf

    def snapshot(self):
        if self.disabled:
            return {'status':'disabled','points':[],'source':'none'}
        if self.demo:
            return {'status':'demo','source':'synthetic','points':[
                {'id':'DEMO1','lat':45.48,'lon':12.25},
                {'id':'DEMO2','lat':45.64,'lon':12.51},
                {'id':'DEMO3','lat':45.78,'lon':12.72},
                {'id':'DEMO4','lat':45.91,'lon':12.64},
            ]}
        with self.lock:
            now=time.monotonic()
            if now-self.checked < 1.5:
                return self.data
            self.checked=now
            try:
                st=self.path.stat()
                signature=(st.st_mtime_ns,st.st_size)
                if signature == self.signature:
                    return self.data
                if st.st_size > MAX_CONFIG_BYTES:
                    raise ValueError('Configuration exceeds size limit')
                with self.path.open('rb') as f:
                    data=f.read(MAX_CONFIG_BYTES+1)
                if len(data)>MAX_CONFIG_BYTES:
                    raise ValueError('Configuration exceeds size limit')
                after=self.path.stat()
                if signature != (after.st_mtime_ns,after.st_size):
                    raise ValueError('Configuration changed during read')
                if data.startswith((b'\xff\xfe',b'\xfe\xff')):
                    content=data.decode('utf-16')
                else:
                    content=data.decode('utf-8-sig',errors='replace')
                plan=parse_mcf_plan(content)
                self.data={'status':'saved' if plan['points'] else 'no_route',**plan,'source':'main.mcf','modified':st.st_mtime}
                self.signature=signature
            except FileNotFoundError:
                self.signature=None
                self.data={'status':'missing','points':[],'source':'main.mcf'}
            except (OSError,ValueError,UnicodeError) as ex:
                self.signature=None
                # Avoid exposing the user's filesystem path through HTTP.
                self.data={'status':'unreadable','points':[],'source':'main.mcf','detail':type(ex).__name__ if isinstance(ex,OSError) else str(ex)}
            return self.data
