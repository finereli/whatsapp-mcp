#!/usr/bin/env python3
"""Daily front-page views and Get-started clicks on the hosted copy, from Cloudflare's analytics.

Usage: CLOUDFLARE_API_TOKEN=... python3 scripts/landing-stats.py [since YYYY-MM-DD]

Views are GET / answered 200 (signed-in people land on their dashboard at / too, so it runs a little high);
clicks are GET /setup, where the front page's main button goes. Signups per day come from the service itself:
curl -H "x-pin: $PIN" https://whatsapp.finereli.com/debug?u=signups
"""
import json, os, sys, urllib.request

ZONE = '59f75fbba3534fdf956027b102985be7'  # finereli.com
HOST = 'whatsapp.finereli.com'
since = sys.argv[1] if len(sys.argv) > 1 else '2026-11-20'

def daily(path, status):
    q = '''{ viewer { zones(filter:{zoneTag:"%s"}) { httpRequestsAdaptiveGroups(limit:200, filter:{date_geq:"%s", clientRequestHTTPHost:"%s", clientRequestPath:"%s", clientRequestHTTPMethodName:"GET"%s}, orderBy:[date_ASC]) { count dimensions { date } } } } }''' % (
        ZONE, since, HOST, path, f', edgeResponseStatus:{status}' if status else '')
    req = urllib.request.Request('https://api.cloudflare.com/client/v4/graphql', data=json.dumps({'query': q}).encode(),
                                 headers={'Authorization': 'Bearer ' + os.environ['CLOUDFLARE_API_TOKEN'], 'Content-Type': 'application/json'})
    d = json.load(urllib.request.urlopen(req))
    if d.get('errors'): sys.exit(d['errors'])
    return {g['dimensions']['date']: g['count'] for g in d['data']['viewer']['zones'][0]['httpRequestsAdaptiveGroups']}

views, clicks = daily('/', 200), daily('/setup', None)
print('date        views  clicks  click rate')
for day in sorted(set(views) | set(clicks)):
    v, c = views.get(day, 0), clicks.get(day, 0)
    print(f'{day}  {v:5}  {c:6}  {c / v:6.1%}' if v else f'{day}  {v:5}  {c:6}')
