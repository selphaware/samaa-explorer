import csv,subprocess,sys
sys.path.insert(0,'tools')
import webb_check as C
subprocess.run(['python','-u','tools/rubin_tiles.py','cut','/tmp/tiles','supernova-sn-2026gzf-field'])
subprocess.run(['python','-u','probe/solve.py'])
done='weic2621d potm2508a wolf-rayet-apep potm2603b potm2603c weic2517b potm2509b potm2509c potm2509d potm2509e potm2509f potm2509g potm2509h potm2509i weic2519a weic2612a'.split()
ids=[r['image'] for r in C.rows()]; k=ids.index('carinanebula3'); order=done+ids[k+1:]+[i for i in ids[:k+1] if i not in done]
subprocess.run(['python','-u','tools/webb_check.py','large','c.json',*order])
