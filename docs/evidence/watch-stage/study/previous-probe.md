# Original YouTube probe

This is the measurement body of the Windows run at `d50ba38`. The surrounding
harness started a dedicated WebView2 profile, attached to main and checked its
profile digest as in the stage collector. It printed the running build head.
The probe recorded observations. The offline receipt check asserts the values
in the saved output without contacting the service again.

```javascript
  await main.waitForTimeout(1500); await main.locator('input[data-feature=open-site]').fill("https://www.youtube.com/watch?v=kCc8FmEb1nY",{timeout:12000})
  await main.locator('input[data-feature=open-site]').press('Enter')
  const site=await until(()=>pages().find(p=>p.url().includes("accounts.google.com")),Boolean,"gate").catch(async e=>{console.log(pages().map(p=>p.url()),await main.locator("body").innerText());throw e})
  const client=await site.context().newCDPSession(site)
  await client.send('Network.enable')
  client.on('Network.requestWillBeSent',e=>{if(e.type==='Document')console.log(e.requestId,e.request.url.split("?")[0],e.request.headers.Referer)})
  site.on('response',r=>{if(r.request().isNavigationRequest()||r.url().includes('/youtubei/v1/player'))console.log(r.status(),r.url().split('?')[0])})
  site.on('requestfailed',r=>{if(r.isNavigationRequest())console.log(r.failure())})
  client.on('Network.requestWillBeSentExtraInfo',e=>{if(e.headers['sec-fetch-dest']==='document'||e.headers['Sec-Fetch-Dest']==='document')console.log('Network.requestWillBeSentExtraInfo',e.requestId,e.headers[':path']?.split('?')[0],e.headers.Referer??e.headers.referer??'NO REFERER')})
  await site.locator('[data-vto=skip-sign-in]').click({timeout:15000})
  await until(()=>site.url(),u=>u.includes('/embed/'),'post-gate embed')
  for(const signed of [false,true]) {
    if (signed) {
      await site.context().addCookies([{name:'SID',value:'fixture-only',domain:'.youtube.com',path:'/',secure:true}])
      await main.locator('input[data-feature=open-site]').fill("https://youtu.be/kCc8FmEb1nY")
      await main.locator('input[data-feature=open-site]').press('Enter')
      await until(()=>site.url(),u=>u.startsWith('https://www.youtube.com/embed/'),'session embed')
    }
    await site.waitForTimeout(3200); const [x,y]=await site.evaluate(()=>[innerWidth/2,innerHeight/2]); await site.mouse.click(x,y); await site.waitForTimeout(5500)
    console.log(await site.evaluate(()=>[location.href,document.referrer,document.body.innerText.slice(0,200),document.querySelector('.ytp-error')?.outerHTML.slice(0,450),document.querySelector('video')?.readyState,document.querySelector('#movie_player')?.getPlayerResponse?.()?.playabilityStatus?.status]))
  }
  for(const code of [101,150,153]){
    if(code!==101) {
      await main.locator('input[data-feature=open-site]').fill("https://www.youtube.com/shorts/kCc8FmEb1nY")
      await main.locator('input[data-feature=open-site]').press('Enter')
      await until(()=>site.url(),u=>u.includes('/embed/'),'shorts embed')
    }
    await site.waitForFunction(()=>!!document.getElementById('movie_player'))
    await site.evaluate(code=>{const e=document.createElement('div');e.className='ytp-error';e.textContent='오류 '+code;document.body.prepend(e)},code)
    await until(()=>site.url(),u=>u.includes('vto_stage=1'),'fallback '+code)
    await site.waitForTimeout(3800)
    const info=await site.evaluate(()=>[location.href,innerWidth,innerHeight,...['#movie_player','video','#masthead-container','#secondary','#comments'].map(q=>{const el=document.querySelector(q); if(!el)return null;const r=el.getBoundingClientRect();return [r.x,r.y,r.width,r.height,getComputedStyle(el).visibility]})])
    console.log(code,info)
  }
```
