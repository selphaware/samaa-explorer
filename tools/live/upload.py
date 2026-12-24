"""Checks freshly collected files and puts them on https://samaa.selpha.com in place of the last ones.

    python tools/live/upload.py FOLDER [--check-only]

Looks in FOLDER for satellites.json (tools/live/satellites.py) and craft.json (tools/solar/build.py craft);
a file that is not there is left alone, one that does not look right stops the run and the site keeps its
last good copy. Standard library and the AWS CLI only, signed in as the deploy-only role. Browsers and
CloudFront keep these files for half an hour, so no cache needs clearing.
"""
import datetime
import json
import pathlib
import subprocess
import sys

STACK = 'samaa-selpha'
REGION = 'eu-west-2'
CACHE = 'public, max-age=1800'
APP = pathlib.Path(__file__).resolve().parents[2] / 'app'
COLUMNS = ('kind', 'name', 'id', 'year', 'epoch', 'n', 'e', 'i', 'node', 'peri', 'm', 'drag')


def check_satellites(doc):
    count = len(doc['id'])
    age = datetime.datetime.now(datetime.timezone.utc) - datetime.datetime.fromisoformat(doc['collected'].replace('Z', '+00:00'))
    if count < 8000:
        return f'only {count} satellites'
    if any(len(doc[column]) != count for column in COLUMNS):
        return 'its columns differ in length'
    if 25544 not in doc['id']:
        return 'the International Space Station is missing'
    if not datetime.timedelta(0) <= age < datetime.timedelta(hours=2):
        return f"it was collected at {doc['collected']}"
    return ''


def check_craft(doc):
    solar = json.loads((APP / 'data/sky/solar.json').read_text(encoding='utf-8'))
    known = {c['id'] for c in solar['spacecraft']}
    if (doc['epoch'], doc['span']) != (solar['epoch'], solar['span']):
        return 'its time scale is not that of solar.json'
    if len(doc['spacecraft']) < 8:
        return f"only {len(doc['spacecraft'])} spacecraft"
    if any(c['id'] not in known or not c['pieces'] for c in doc['spacecraft']):
        return 'a spacecraft in it is unknown or has no positions'
    return ''


CHECKS = {'satellites.json': check_satellites, 'craft.json': check_craft}


def aws(*args):
    return subprocess.run(['aws', *args], check=True, text=True, capture_output=True).stdout


def main():
    folder = pathlib.Path(sys.argv[1])
    ready = []
    for name, check in CHECKS.items():
        path = folder / name
        if not path.exists():
            continue
        problem = check(json.loads(path.read_text(encoding='utf-8')))
        if problem:
            sys.exit(f'::error::{name} was not put on the site: {problem}. The site keeps its last copy.')
        ready.append(path)
        print(f'{name}: looks right, {path.stat().st_size // 1024} KB')
    if not ready:
        print('Nothing new to put on the site.')
        return
    if '--check-only' in sys.argv:
        return
    outputs = json.loads(aws('cloudformation', 'describe-stacks', '--stack-name', STACK, '--region', REGION,
                             '--query', 'Stacks[0].Outputs', '--output', 'json'))
    bucket = next(o['OutputValue'] for o in outputs if o['OutputKey'] == 'BucketName')
    print(f'::add-mask::{bucket}')  # its name holds the AWS account number, which stays out of this public log
    for path in ready:
        aws('s3', 'cp', str(path), f's3://{bucket}/data/sky/{path.name}', '--content-type', 'application/json',
            '--cache-control', CACHE, '--only-show-errors')
        print(f'{path.name}: on the site')


if __name__ == '__main__':
    main()
