# Aerofly External Instruments — v0.1.0-alpha1

A lightweight, read-only set of original generic flight instruments for Aerofly FS 4 on Windows. The browser displays an independently drawn PFD, ND and moving map. No cockpit textures are extracted, no commands are sent to the aircraft, and there is no dependency on the PAP3 plugin.

**For simulation only. Alpha build: real Aerofly data and display conventions still need validation on the simulator.**

## Quick start (Windows)

1. Install Python 3.10+ from <https://www.python.org/downloads/> if it is not already available.
2. Download the [Aerofly FS4 Bridge repository](https://github.com/jlgabriel/Aerofly-FS4-Bridge) and locate **simplified/bin/AeroflyReader.dll**. The prebuilt Reader is read-only. You do not need to compile anything for this project or install the complete bridge.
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
| PFD | http://127.0.0.1:8090/?view=pfd |
| ND | http://127.0.0.1:8090/?view=nd |
| Moving map | http://127.0.0.1:8090/?view=map |
| Diagnostics | http://127.0.0.1:8090/?view=diag |

## Test without Aerofly

Double-click **demo.bat**. Every view is marked DEMO and uses explicit synthetic movement near Venice. Stop demo before starting live mode on the same port.

## Instruments

- **PFD:** live horizon, pitch ladder, bank scale, IAS tape, altitude tape (MSL), vertical-speed indication, magnetic-heading tape, selected heading and altitude, Mach, GS and AGL. AP status indicates only the actual AP master flag, not mode annunciation. Speed-limit stripes appear when valid VS0/VNE data exist.
- **ND:** magnetic heading-up compass rose, selected heading bug, derived ground track, range rings (5–320 NM), nearby airports and radio aids from the POI database, NAV radio frequencies and selected courses. Station symbols are geographic points, not indications of radio reception.
- **Map:** North-up with follow, drag to pan, zoom, true heading aircraft marker, actual position history and POIs. The schematic gridded map works offline; optionally enable **Basemap** for network tiles (OpenStreetMap, best effort, usage policy applies). No tile prefetch or bulk caching. Only visible tiles are requested. Tile rendering has not been tested against the live provider.
- The app never presents invented ILS deviations, Flight Director bars, FMA modes, barometer settings, or FMC routes. These are currently unavailable/unverified using the Reader schema. Selected NAV course is not a CDI reading; the ND is not a replica of the onboard FMS.
- Track is estimated from successive position samples, invalidated at very low speed, on telemetry breaks or large jumps. It is not instantaneous simulator track.
- When data goes stale/disconnects, PFD and ND are replaced by explicit warning screens, while the map flags the last position as stale.
- ND range and map zoom/basemap preference persist locally in the browser.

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

The protocol adapter supports **AeroflyReader v1.1.0** documented NDJSON telemetry on TCP port 12345. It explicitly rejects an unknown schema rather than displaying incorrectly interpreted data. Its documented units: radians for position and attitude, metres/s for speeds, feet for altitude, MHz for radio frequencies. Missing values are shown as unavailable. No SDK header or binary is included.

Default heading conversion follows the Reader SDK documentation: radians to degrees, wrap to 0–360. A related project describes a mathematical angle convention in Aerofly, so actual heading/course must be checked against the cockpit. If 090° and 000° are swapped or bearings are rotated, try:

```powershell
.\start.bat --heading-convention math
```

If roll or pitch moves inversely:

```powershell
.\start.bat --bank-sign -1
.\start.bat --pitch-sign -1
```

These settings are intentionally not guessed. First verify at headings 000/090/180/270, level flight, then roll right/left, pitch up/down, compare altitude/IAS/VS, check selected AP heading/altitude on PAP3 and observe the map during motion. If you use a different bridge version or encounter missing values, open Diagnostics and click **Export JSON** at a known heading. This exports normalized and raw data for the next iteration.

For a separate tablet over a trusted LAN only:
```powershell
.\start.bat --host 0.0.0.0
```
Then use the PC's LAN IP and port 8090. The browser server has no authentication; default binding is loopback-only. Do not expose it to the internet or untrusted networks. It contains current simulated aircraft position.

If port 8090 is in use, use `start.bat --port 8091`. If Reader is configured on a non-default port, use `--bridge-port 8888`.

## Architecture

AeroflyReader TCP NDJSON -> Python standard-library receiver -> unit normalization, latest-frame store -> local HTTP/SSE server (~30 updates/s) -> browser Canvas renderers. No external frontend packages or mandatory network connection. PFD/ND/Map are decoupled from the protocol adapter for later simulator integrations.

## Tests

```sh
python -m unittest discover -s tests -v
node tests/test_frontend.js
```
Python tests cover unit conversion, frame fragmentation, schema rejection, stale data and track, POI loading, and synthetic TCP-to-SSE HTTP loopback. Node tests use a DOM/Canvas stand-in to catch rendering execution errors, not pixel or browser compatibility. The actual Windows DLL, full bridge schema, browser layout and PAP3 coexistence require live validation. External tools/SDK references:
- <https://github.com/jlgabriel/Aerofly-FS4-Bridge>
- <https://github.com/jlgabriel/Aerofly-FS4-Bridge/tree/main/simplified>
- <https://github.com/jlgabriel/Aerofly-FS4-Bridge/tree/main/simplified/sdk>
