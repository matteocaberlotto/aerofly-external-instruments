"""Optional explicit download of OurAirports public-domain data."""
from pathlib import Path
import urllib.request
import shutil
import csv

ROOT=Path(__file__).resolve().parent/'data'
for name in ('airports.csv','navaids.csv'):
    url=f'https://davidmegginson.github.io/ourairports-data/{name}'
    target=ROOT/name
    temporary=target.with_suffix('.tmp')
    print(f'Downloading {name} ...',flush=True)
    try:
        req=urllib.request.Request(url,headers={'User-Agent':'AeroflyExternalInstruments/0.1 (OurAirports dataset import)'})
        with urllib.request.urlopen(req,timeout=60) as r,temporary.open('wb') as f:
            shutil.copyfileobj(r,f)
        with temporary.open(encoding='utf-8-sig',newline='') as f:
            reader=csv.DictReader(f)
            if not {'ident','latitude_deg','longitude_deg'}.issubset(reader.fieldnames or []) or not next(reader,None):
                raise ValueError('Unexpected CSV format')
        temporary.replace(target)
        print(f'Saved {target.name}')
    finally:
        if temporary.exists(): temporary.unlink()
print('Restart server to load the updated data.')
