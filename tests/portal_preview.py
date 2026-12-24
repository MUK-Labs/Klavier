"""Offline browser regression checks for the project-owned, opaque-origin preview.

Run: CHROME_BIN=/usr/bin/chromium python tests/portal_preview.py
Requires Playwright and a Chromium installation. No physical MIDI device required.
"""
import functools
import http.server
import json
import os
from pathlib import Path
import shutil
import tempfile
import threading
from urllib.parse import urljoin
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / 'test-results'
OUTPUT.mkdir(exist_ok=True)

class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

manifest = json.loads((ROOT / 'portal/metadata.json').read_text())
base = 'https://muk-labs.github.io/Klavier/portal/metadata.json'
assert manifest['version'] == 1
assert manifest['title'] == 'Expressive Performance Lab'
assert urljoin(base, manifest['project']) == 'https://muk-labs.github.io/Klavier/'
for key in ('preview', 'embed'):
    assert (ROOT / 'portal' / manifest[key]).is_file()
assert manifest['category'] == 'learning'
assert 'Performance' in manifest['tags']

with tempfile.TemporaryDirectory() as temp:
    root = Path(temp)
    shutil.copytree(ROOT / 'portal', root / 'Klavier/portal')
    (root / 'index.html').write_text('''<!doctype html><html lang="en"><meta charset="utf-8">
      <title>Portal contract test harness</title><style>body{margin:0;background:#101211}
      iframe{display:block;width:360px;border:0;height:270px;max-width:100%}</style>
      <iframe title="Preview" sandbox="allow-scripts"
      allow="camera 'none'; microphone 'none'; midi 'none'; autoplay 'none'"
      src="/Klavier/portal/index.html?prlToken=test-token&amp;embed=1&amp;motion=on"></iframe>
      <script>window.messages=[];const frame=document.querySelector('iframe');
      addEventListener('message',e=>{if(e.source!==frame.contentWindow||e.data?.token!=='test-token')return;
        messages.push(e.data);if(e.data.type==='prl:resize')frame.style.height=Math.max(180,Math.min(520,e.data.height))+'px';});
      window.visibility=(active,token='test-token')=>frame.contentWindow.postMessage({type:'prl:visibility',active,token},'*');
      </script></html>''')
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(QuietHandler, directory=temp))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f'http://127.0.0.1:{server.server_port}/'
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, executable_path=os.getenv('CHROME_BIN'), args=['--no-sandbox'])
            context = browser.new_context(viewport={'width':1024, 'height':800})
            context.add_init_script('''window.__hardwareRequests=0;
              navigator.requestMIDIAccess=()=>{window.__hardwareRequests++;throw Error('MIDI forbidden')};
              if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=()=>{window.__hardwareRequests++;throw Error('Media forbidden')};
              Object.defineProperty(window,'localStorage',{get(){throw Error('Storage forbidden')}});
              Object.defineProperty(window,'indexedDB',{get(){throw Error('Storage forbidden')}});''')
            page = context.new_page()
            errors, requests = [], []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.on('request', lambda request: requests.append(request.url))
            page.goto(url)
            page.wait_for_function("messages.some(m=>m.type==='prl:ready')")
            frame = page.frame_locator('iframe')
            expect(page.locator('iframe')).to_have_attribute('sandbox', 'allow-scripts')
            expect(frame.locator('#notes button')).to_have_count(10)
            assert frame.locator('body').evaluate('()=>window.__hardwareRequests') == 0
            assert requests == [url, url+'Klavier/portal/index.html?prlToken=test-token&embed=1&motion=on'], requests
            expect(frame.locator('#standalone-link')).to_be_hidden()
            note = frame.get_by_role('button', name='Note 6, C5', exact=True)
            note.focus()
            expect(note).to_have_attribute('aria-pressed','true')
            expect(frame.locator('.reading .first')).to_have_text(['92', '+24 ms', '278 ms'])
            expect(frame.locator('.reading .other')).to_have_text(['76', '-23 ms', '217 ms'])
            note.press('ArrowLeft')
            expect(frame.locator('#position')).to_have_text('Note 5 · G4')
            page.keyboard.press('ArrowRight')
            expect(frame.locator('#position')).to_have_text('Note 6 · C5')
            frame.locator('#vary').press('Enter')
            expect(frame.locator('#partner')).to_have_text('Variation')
            expect(frame.locator('.reading .other')).to_have_text(['109', '+10 ms', '302 ms'])
            # Check all three axes and the full passage, including both endpoints.
            for gain in ('0','1','2'):
                for measure in ['velocity','timing','duration']:
                    frame.locator('#'+measure).fill(gain)
                for i in range(10):
                    frame.locator('#notes button').nth(i).click()
                    values = frame.locator('.reading .first').all_text_contents()
                    actual = frame.locator('.reading .other').all_text_contents()
                    for value, reference, result in zip(values,[64,0,230],actual):
                        expected = reference + int(gain) * (int(value.split()[0]) - reference)
                        assert int(result.split()[0]) == expected, (i, gain, values, actual)
            frame.locator('#velocity').press('ArrowLeft')
            expect(frame.locator('output').first).to_have_text('1.9×')
            frame.locator('#compare').click()
            note.click()
            expect(frame.locator('.reading .other')).to_have_text(['76', '-23 ms', '217 ms'])
            frame.locator('#vary').click()
            expect(frame.locator('#velocity')).to_have_value('1.9')
            page.evaluate('visibility(false)')
            # Static, user-driven comparisons stay usable when the host pauses motion.
            frame.locator('#timing').fill('0')
            expect(frame.locator('.reading .other').nth(1)).to_have_text('0 ms')
            assert frame.locator('body').evaluate('()=>document.getAnimations().length') == 0
            page.screenshot(path=str(OUTPUT/'portal-sandbox.png'))
            for width in (210, 230, 280, 320, 348, 375, 581, 600, 870):
                page.locator('iframe').evaluate('(el,w)=>el.style.width=w+"px"', width)
                for mode in ('compare', 'vary'):
                    frame.locator('#'+mode).click()
                    page.wait_for_timeout(80)
                    assert frame.locator('body').evaluate('()=>document.documentElement.scrollWidth <= innerWidth'), width
                    assert frame.locator('body').evaluate('()=>document.body.scrollHeight <= innerHeight'), width
                    assert 180 <= page.locator('iframe').evaluate('el=>el.clientHeight') <= 520
            assert frame.locator('body').evaluate('()=>window.__hardwareRequests') == 0
            assert len(requests) == 2, requests
            page.goto(url+'Klavier/portal/?motion=off')
            expect(page.locator('#standalone-link')).to_be_visible()
            page.set_viewport_size({'width':375,'height':700})
            page.screenshot(path=str(OUTPUT/'portal-mobile.png'), full_page=True)
            page.set_viewport_size({'width':720,'height':650})
            page.screenshot(path=str(OUTPUT/'portal-wide.png'), full_page=True)
            assert not errors, errors
            context.close()
            context = browser.new_context(reduced_motion='reduce', has_touch=True)
            page = context.new_page()
            page.goto(url)
            frame = page.frame_locator('iframe')
            frame.locator('#vary').tap()
            frame.locator('svg').first.tap(position={'x':15,'y':20})
            expect(frame.locator('#position')).to_have_text('Note 1 · C4')
            expect(frame.locator('.reading .other').nth(1)).to_have_text('0 ms')
            assert frame.locator('body').evaluate('()=>document.getAnimations().length') == 0
            context.close()
            browser.close()
    finally:
        server.shutdown()
print('PASS: opaque sandbox, note comparisons, variation gains, keyboard, touch, reduced motion and responsive layouts.')
