from pathlib import Path
import json
import os
import sys
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[1]
root=repo/'mobile'
out=Path(sys.argv[1]) if len(sys.argv)>1 else root/'.qa'
out.mkdir(parents=True, exist_ok=True)
html=(root/'companion/index.html').read_text()
css=(root/'companion/styles.css').read_text()
core=(root/'src/core.mjs').read_text()
app=(root/'companion/app.mjs').read_text().split('\n',1)[1]
html=html.replace('<link rel="stylesheet" href="/companion/styles.css">',f'<style>{css}</style>')
html=html.replace('<script type="module" src="/companion/app.mjs"></script>',f'<script type="module">{core}\n{app}</script>')
results=[]
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.getenv('DRIVERMEMORY_CHROMIUM') or None,headless=True,args=['--no-sandbox'])
    page=browser.new_page(viewport={'width':1440,'height':1100},device_scale_factor=1)
    errors=[]
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.set_content(html,wait_until='load')
    page.wait_for_function("document.getElementById('notice').textContent.startsWith('No trip loaded')")
    assert page.locator('#export-profile').is_disabled()
    results.append('Empty state disables exports')
    page.screenshot(path=str(out/'drivermemory-companion-empty.png'),full_page=True)
    page.locator('#demo').click()
    assert page.locator('#intervals').inner_text()=='179'
    assert 'SYNTHETIC DEMO' in page.locator('#notice').inner_text()
    assert not page.locator('#export-profile').is_disabled()
    results.append('Synthetic demo displays 179 intervals and explicit label')
    page.locator('#preview').click()
    report=json.loads(page.locator('#report-text').inner_text())
    assert report['transmission_enabled'] is False and report['recipient'] is None
    results.append('Insurance report is local-only with no recipient')
    page.locator('#close-preview').click()
    assert page.locator('#report').is_hidden()
    page.locator('#premium').fill('2400')
    assert page.locator('#saving').inner_text()=='$240.00'
    page.locator('#pace').select_option('gentle')
    with page.expect_download() as download:
        page.locator('#export-profile').click()
    profile=json.loads(Path(download.value.path()).read_text())
    assert profile['preferences']['pace']=='gentle'
    assert profile['compatibility']['actuation_allowed'] is False
    results.append('Portable JSON download has selected preference and no actuation')
    page.screenshot(path=str(out/'drivermemory-companion-preview.png'),full_page=True)
    page.locator('#clear').click()
    assert page.locator('#intervals').inner_text()=='--'
    assert page.locator('#preview').is_disabled()
    results.append('Clear removes loaded metrics and disables report')
    page.locator('#trip-file').set_input_files({'name':'bad.json','mimeType':'application/json','buffer':b'{bad'})
    assert not page.locator('#error').is_hidden()
    results.append('Malformed import displays an error')
    page.locator('#demo').click()
    with page.expect_download() as download:
        page.locator('#export-trip').click()
    raw=Path(download.value.path()).read_bytes()
    (out/'demo-phone-trip.json').write_bytes(raw)
    page.locator('#clear').click()
    page.locator('#trip-file').set_input_files({'name':'trip.json','mimeType':'application/json','buffer':raw})
    page.wait_for_function("document.getElementById('intervals').textContent==='179'")
    results.append('Sanitized trip exports and reimports correctly')
    t=json.loads(raw); t['role']='passenger'
    page.locator('#trip-file').set_input_files({'name':'passenger.json','mimeType':'application/json','buffer':json.dumps(t).encode()})
    page.wait_for_function("document.getElementById('intervals').textContent==='0'")
    results.append('Passenger import produces zero learning intervals')
    page.set_viewport_size({'width':390,'height':844})
    page.locator('#demo').click()
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.screenshot(path=str(out/'drivermemory-companion-mobile.png'),full_page=True)
    results.append('390px layout has no horizontal overflow')
    assert errors == [], errors
    results.append('No JavaScript runtime errors')
    browser.close()
(out/'companion-qa.json').write_text(json.dumps({'method':'Offline Chromium: actual CSS/core/app source inlined; HTTP preview blocked by authoring environment','checks':results,'passed':len(results),'errors':errors},indent=2))
print(json.dumps({'passed':len(results),'checks':results},indent=2))
