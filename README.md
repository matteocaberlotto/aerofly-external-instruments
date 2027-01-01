# Aerofly External Instruments — v0.2.0-alpha2

A lightweight, read-only set of original generic flight instruments for Aerofly FS 4 on Windows. The browser displays an independently drawn PFD, ND, moving map and Systems Display (SYS). No cockpit textures are extracted, no commands are sent to the aircraft, and there is no dependency on the PAP3 plugin.

**For simulation only. Alpha build: real Aerofly data and display conventions still need validation on the simulator.**

## Quick start (Windows)

1. Install Python 3.10+ from <https://www.python.org/downloads/> if it is not already available.
2. Obtain **AeroflyReader.dll v1.1.0**, from the [Aerofly FS4 Bridge repository](https://github.com/jlgabriel/Aerofly-FS4-Bridge) (documented path simplified/bin/AeroflyReader.dll), or from the same author's [AFS4-XCSoar v2.0.0 release](https://github.com/jlgabriel/afs4-xcsoar-integration/releases/tag/2.0.0). The latter was used successfully during live testing. The prebuilt Reader is read-only. You do not need XCSoar, the full Bridge or a DLL rebuild.
3. Copy the file to:
   `%USERPROFILE%\Documents\Aerofly FS 4\external_dll\AeroflyReader.dll`
   Use your actual Aerofly user directory if Documents has been redirected (e.g. OneDrive).
   Do not load Reader and full Bridge together on the same TCP port. If you have the full bridge already installed, temporarily move it out of the external_dll folder or configure different ports. Do not remove your PAP3 plugin.
4. Start Aerofly FS 4 and load an aircraft.
5. Extract this ZIP into a normal directory and double-click **start.bat**. It starts the server and opens your browser at <http://127.0.0.1:8090/>.
6. Open each instrument in its own browser window (click the arrow on a panel, or use the URLs below), move it to the external monitor and click ⛶ or press F11. The browser/OS controls window placement. Use separate browser windows rather than tabs for separate physical displays.
7. Close the console or press Ctrl+C to stop the server. Aerofly can remain open.

| View | URL |
|---|---|
| All | http://127.0.0.1:8090/?view=all |
| PFD + ND (one display) | http://127.0.0.1:8090/?view=dual |
| PFD | http://127.0.0.1:8090/?view=pfd |
| ND | http://127.0.0.1:8090/?view=nd |
| Moving map | http://127.0.0.1:8090/?view=map |
| Systems Display | http://127.0.0.1:8090/?view=sys |
| Map + SYS (one display) | http://127.0.0.1:8090/?view=map-sys |
| Diagnostics | http://127.0.0.1:8090/?view=diag |

## Two external monitors

Open these two windows and move each to its own monitor:

- Monitor 1: **PFD + ND** — <http://127.0.0.1:8090/?view=dual>
- Monitor 2: **Map + SYS** — <http://127.0.0.1:8090/?view=map-sys>

Press F11 or use the fullscreen button in each window. If you prefer the full-width map on monitor 2, its original standalone view remains available. All shows the four instruments in a 2×2 grid.

Each paired view has one compact toolbar and no footer. The ND range selector remains in the toolbar; the map keeps its zoom, Follow and Basemap controls. The map in the second pair is slightly wider than SYS. The renderers use compact layouts for narrow instrument areas (e.g. 1024×600 overall) and uniform scaling.

To update an existing alpha4 installation, stop the server, update `server.py` and the three files in `web/`, and restart `start.bat`. Keep your existing `data/` directory, including downloaded POIs. The Reader DLL and existing telemetry conversions are unchanged.

## Test without Aerofly

Double-click **demo.bat**. Every view is marked DEMO and uses explicit synthetic movement near Venice. Stop demo before starting live mode on the same port.

## Instruments

- **PFD:** live horizon, pitch ladder, bank scale, IAS tape, altitude tape (MSL), vertical-speed indication, magnetic-heading tape, selected heading and altitude, Mach, GS and AGL. AP status indicates only the actual AP master flag, not mode annunciation. Speed-limit stripes appear when valid VS0/VNE data exist.
- **ND:** magnetic heading-up compass rose, selected heading bug, derived ground track, range rings (5–320 NM), nearby airports and radio aids from the POI database, NAV radio frequencies and selected courses. Station symbols are geographic points, not indications of radio reception.
- **Map:** North-up with follow, drag to pan, zoom, true heading aircraft marker, actual position history and POIs. The schematic gridded map works offline; optionally enable **Basemap** for network tiles (OpenStreetMap, best effort, usage policy applies). No tile prefetch or bulk caching. Only visible tiles are requested. Tile rendering has not been tested against the live provider.
- **SYS:** original, aircraft-independent engine and configuration display. Shows two reported engine channels (running status and throttle-lever position), overall throttle, global gear position, flap extension, parking brake, estimated ground/airborne state and angle of attack. See the table below for the data mapping and limitations.
- The app never presents invented ILS deviations, Flight Director bars, FMA modes, barometer settings, or FMC routes. These are currently unavailable/unverified using the Reader schema. Selected NAV course is not a CDI reading; the ND is not a replica of the onboard FMS.
- Track is estimated from successive position samples, invalidated at very low speed, on telemetry breaks or large jumps. It is not instantaneous simulator track.
- When data goes stale/disconnects, PFD, ND and SYS are replaced by explicit warning screens, while the map flags the last position as stale.
- ND range and map zoom/basemap preference persist locally in the browser.

## Systems Display telemetry

SYS uses only existing Reader fields:

| Indication | Raw field(s) | Interpretation |
|---|---|---|
| Engine state | `engine_running_1`, `engine_running_2` | Boolean / 0 or 1 |
| Engine throttle lever | `engine_throttle_1`, `engine_throttle_2` | 0–1 → 0–100% |
| Overall throttle | `throttle` | 0–1 → 0–100% |
| Gear | `gear` | Global position: up, intermediate or down |
| Flaps | `flaps` | Normalized extension, not degrees or detent number |
| Parking brake | `parking_brake` | Boolean / 0 or 1 |
| Estimated ground state | `height`, `ground_speed` | AGL and ground-speed heuristic; not weight-on-wheels |
| Angle of attack | `angle_of_attack` | Radians → degrees |

A missing or invalid field is shown as unavailable rather than converted to zero. A valid zero remains zero. Two engine channels are shown because those are the fields exposed by the Reader; they do not establish the number of engines fitted to an aircraft. In particular, single-engine and fixed-gear aircraft may report unused channels or non-applicable fields as zero. Throttle position is not N1, N2, thrust, RPM, EGT or fuel flow; gear position is not individual wheel/leg lock confirmation. Actual aileron, elevator, rudder and spoiler positions and other system parameters are not exposed by the schema and are not simulated by this display.

**v0.2.0-alpha2 ground-state fix:** live testing found that `on_ground` can report 1/true both on the ground and in flight. It remains available in diagnostics but no longer drives SYS. Instead, `ground_state_estimate` uses normalized AGL and ground speed: above 50 ft → AIRBORNE (EST.); 0–20 ft with 0–30 kt ground speed → GROUND (EST.); other valid AGL up to 50 ft → LOW AGL; invalid or missing AGL → unavailable. This is intentionally a heuristic, not a gear-contact sensor; it can misclassify hovering aircraft, low-level flight or inaccurate terrain height. Thresholds have not yet been calibrated on live aircraft. To update v0.2.0-alpha1, replace `server.py` and `web/app.js` and restart the server; reload the browser windows. No DLL update or POI changes are required.

The demo values are explicitly synthetic. Use Diagnostics → Export JSON if a value does not match the cockpit.

## Points of interest

Six sample airport POIs are bundled (LIPZ, LIPH, LIPQ, LIPX, LIPE and LIMC), from OurAirports. For worldwide airport and VOR/DME/NDB symbols, run **download-pois.bat** once with internet available, then restart the server. It downloads two public-domain CSVs directly from the OurAirports data mirror. Neither chart tiles nor worldwide CSVs are bundled.

To define your own points, edit `data/custom_pois.csv` (UTF-8; keep header):

```csv
ident,name,type,latitude_deg,longitude_deg
MYPOINT,Example custom point,poi,45.55,12.40
```

This example is illustrative, not an actual navigation fix. Restart to reload. Sources:
- <https://ourairports.com/data/>
- <https://ourairports.com/help/data-dictionary.html>
- <https://operations.osmfoundation.org/policies/tiles/>

## Live testing and calibration

The protocol adapter supports **AeroflyReader v1.1.0** NDJSON telemetry on TCP port 12345. It explicitly rejects an unknown schema rather than displaying incorrectly interpreted data. Missing values are shown as unavailable. No SDK header or binary is included.

### Changes in alpha2

- **Heading:** Aerofly native angles are mathematical (radians, counter-clockwise from east), so convert to a compass bearing using `(90 - degrees(raw)) % 360`. The user observed 165° in alpha1 while the cockpit indicated 285°; the corrected conversion produces exactly 285°. The same normalization drives the PFD, ND, map, selected heading and courses.
- **Altitude:** the tested Reader appears to emit native metres rather than feet despite its README. Altitude, height/AGL and AP-selected altitude now default to metres-to-feet conversion. 5,486.4 m corresponds to 18,000 ft, while the reported 5,847 m corresponds to approximately 19,183 ft. The remaining discrepancy must be checked against the actual cockpit altitude versus selected altitude and pressure reference; no arbitrary offset is applied.
- DEMO generates raw inputs in the appropriate conventions, so display values remain unchanged.
- The diagnostic export contains the protocol conversion configuration as well as raw and normalized values.
- No DLL replacement is needed for this update. If updating an existing folder, stop the server and replace only `server.py` and `README.md` for the functional fix (the tests are also updated); preserve downloaded/custom POI data.

The default raw units are metres, metres/s, radians and Hz for NAV radio frequencies, with navigation units in the UI. Alpha4 converts NAV1/NAV2 from Hz to MHz (e.g. 114100000 Hz → 114.10 MHz); already-normalized MHz values are also accepted, and missing or zero frequencies display as unavailable. To update alpha3, replace only `server.py` and restart the server. Pitch/bank signs are unchanged from alpha1. To override if a different DLL build already normalizes its values:

```powershell
.\start.bat --heading-convention compass
.\start.bat --altitude-unit ft
.\start.bat --selected-altitude-unit ft
.\start.bat --true-heading-convention compass
```

The last flag overrides only true heading (map orientation and true geographical angles); the selected-altitude flag overrides only AP target altitude. Do not use any of these flags unless you observe a mismatch with the default.

If roll or pitch moves inversely:

```powershell
.\start.bat --bank-sign -1
.\start.bat --pitch-sign -1
```

First verify at headings 000/090/180/270, level flight, then roll right/left, pitch up/down, compare altitude/IAS/VS, check selected AP heading/altitude on PAP3 and observe the map during motion. If you use a different bridge version or encounter missing values, open Diagnostics and click **Export JSON** at a known heading. This exports normalized and raw data for the next iteration.

For a separate tablet over a trusted LAN only:
```powershell
.\start.bat --host 0.0.0.0
```
Then use the PC's LAN IP and port 8090. The browser server has no authentication; default binding is loopback-only. Do not expose it to the internet or untrusted networks. It contains current simulated aircraft position.

If port 8090 is in use, use `start.bat --port 8091`. If Reader is configured on a non-default port, use `--bridge-port 8888`.

## Architecture

AeroflyReader TCP NDJSON -> Python standard-library receiver -> unit normalization, latest-frame store -> local HTTP/SSE server (~30 updates/s) -> browser Canvas renderers. No external frontend packages or mandatory network connection. PFD/ND/Map/SYS are decoupled from the protocol adapter for later simulator integrations.

## Tests

```sh
python -m unittest discover -s tests -v
node tests/test_frontend.js
```
Python tests cover unit conversion, frame fragmentation, schema rejection, stale data and track, POI loading, and synthetic TCP-to-SSE HTTP loopback. Node tests use a DOM/Canvas stand-in to catch rendering execution errors, not pixel or browser compatibility. Alpha1 was confirmed to work on the user’s simulator. Alpha2 heading and altitude corrections were confirmed on the live simulator. Alpha3 paired layout and alpha4 radio frequency corrections were confirmed by the user. v0.2.0-alpha1 adds synthetic-data tests for systems normalization, unknown values, stale state and both new views. The SYS and paired map/SYS layout were subsequently tested live; the unreliable on_ground flag was observed. v0.2.0-alpha2 adds ground-state heuristic regression tests, including misleading or missing flags, missing AGL, low-altitude uncertainty and unit normalization. The estimated state needs live validation. External tools/SDK references:
- <https://github.com/jlgabriel/Aerofly-FS4-Bridge>
- <https://github.com/jlgabriel/Aerofly-FS4-Bridge/tree/main/simplified>
- <https://github.com/jlgabriel/Aerofly-FS4-Bridge/tree/main/simplified/sdk>
