"""Offline Chromium smoke test for account UI. No live account is created."""
from __future__ import annotations
import argparse, re
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect
ROOT=Path(__file__).resolve().parents[1]
SESSION={"user":{"email":"owner@example.test","name":"Owner"},"tenant":{"name":"Test Mobility","slug":"test-mobility","plan":"pilot"},"role":"owner","csrf_token":"fixture-csrf"}
SUMMARY={"drivers":0,"telemetry_events":0,"human_samples":0,"personalization_ready_profiles":0,"plan":"pilot","status":"active","storage":"sqlite","ads_samples":0}

def fixture(browser,width=1280,me=404,summary=200):
    ctx=browser.new_context(viewport={"width":width,"height":900}); page=ctx.new_page(); calls=[]; errors=[]; page.on("pageerror",lambda e:errors.append(str(e))); page.route("**/*",lambda r:r.abort())
    def api(_source,url,opt):
        p=urlsplit(url); assert p.hostname=="api.drivermemory.com"; path=p.path; calls.append((opt.get("method","GET"),path))
        if path=="/v1/auth/me": status,body=me,(SESSION if me==200 else {"detail":"Not authenticated"})
        elif path=="/v1/auth/register": status,body=200,SESSION
        elif path=="/v1/tenant/summary": status,body=summary,(SUMMARY if summary==200 else {"detail":"Fixture failure"})
        else: status,body=200,[]
        return {"status":status,"body":body}
    page.expose_binding("__api",api)
    html=(ROOT/"app/index.html").read_text(); html=re.sub(r'<script\b[^>]*src="app.js"[^>]*></script>','',html); html=re.sub(r'<(?:link|img)\b[^>]*>','',html); page.set_content(html); page.add_style_tag(content=(ROOT/"app/styles.css").read_text())
    page.evaluate("""() => { window.fetch=async(u,o={})=>{const r=await window.__api(u,o);return new Response(JSON.stringify(r.body),{status:r.status,headers:{'Content-Type':'application/json'}})} }"""); page.add_script_tag(content=(ROOT/"app/app.js").read_text()); page.wait_for_timeout(50); return ctx,page,calls,errors

def fill(page):
    page.locator('#showRegister').click()
    for k,v in {'registerName':'Owner','registerEmail':'owner@example.test','registerPassword':'strong-password-123','workspaceName':'Test Mobility','workspaceSlug':'test-mobility'}.items(): page.locator('#'+k).fill(v)

def main():
    ap=argparse.ArgumentParser(); ap.add_argument('--chromium'); a=ap.parse_args(); passed=0
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True,**({'executable_path':a.chromium} if a.chromium else {}))
        try:
            for width in (1280,390):
                ctx,page,calls,errors=fixture(browser,width=width)
                try:
                    expect(page.locator('#connectionError')).to_contain_text('HTTP 404'); fill(page); page.locator('#workspaceSlug').press('Enter'); expect(page.locator('#appView')).to_be_visible(); expect(page.locator('#tenantName')).to_have_text('Test Mobility'); assert calls.count(('GET','/v1/auth/me'))==1; assert not errors; passed+=1
                finally: ctx.close()
            ctx,page,calls,errors=fixture(browser,summary=401)
            try:
                fill(page); page.locator('#registerButton').click(); expect(page.locator('#loginError')).to_contain_text('Your account was created'); expect(page.locator('#appView')).to_be_hidden(); assert not errors; passed+=1
            finally: ctx.close()
        finally: browser.close()
    print(f'PASS: {passed} mocked Chromium scenarios; live DNS/CORS/cookies/deployment not tested.')
if __name__=='__main__': main()
