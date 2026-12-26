import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, unlinkSync, utimesSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function verifyDiagnosticProgress({fixturePath,screenshot,rpc,evaluate,request,data,waitFor,clickNav,button}) {
  assert.match(basename(fixturePath), /^focused-[a-f0-9]{32}$/);
  assert.equal(process.env.LOCALAPPDATA, join(fixturePath,'local'));
  const dir = join(process.env.LOCALAPPDATA,'Temp');
  mkdirSync(dir,{recursive:true});
  const files=[];
  const history=async ()=>(await data('history')).diagnostics;
  const old=new Date(Date.now()-3*86400000);
  const progress="document.querySelector('[aria-label=诊断进度]')";
  const trigger="document.querySelector('.workspace button.primary')";
  const dashboardButton=label=>`[...document.querySelectorAll('.workspace button')].find(b=>b.textContent.trim()==='${label}')`;
  const waitForScan=async (phase) => {
    const deadline=Date.now()+20000;
    while(Date.now()<deadline) {
      const count=await evaluate(`${progress}?.querySelector('small')?.innerText`);
      if(count && /已检查 [1-9]\d* 项/.test(count)) {
        console.log(`Observed scan (${phase}):`, count);
        return;
      }
      await delay(15);
    }
    assert.fail(`No temporary-file progress received during ${phase}. Saved reports: ${(await history()).length}`);
  };
  try {
    for(let i=0;i<9000;i++){
      const file=join(dir,'diagnostic-'+i+'.tmp');
      writeFileSync(file,'fixture',{flag:'wx'});
      files.push(file);
    }
    utimesSync(files[0],old,old);
    const pending=await data('scan',{group:'temporary'});
    assert.ok(pending.files.some(item=>item.path===files[0]));
    assert.equal((await history()).length,0);
    // A warm scan of 9,000 recent files can finish between progress updates.
    // Add the older files after the preview so all UI runs have time to render
    // a real count while the original one-item cleanup selection stays intact.
    for(let i=files.length;i<19000;i++){
      const file=join(dir,'diagnostic-'+i+'.tmp');
      writeFileSync(file,'fixture',{flag:'wx'});
      files.push(file);
      utimesSync(file,old,old);
    }
    await evaluate(`${dashboardButton('运行诊断')}.click()`);
    await waitForScan('cancel');
    assert.equal(await evaluate(`${progress}.querySelector('[aria-current=step]').textContent`),'3临时文件');
    assert.equal(await evaluate(`${trigger}.disabled`),true);
    const parallel=await request('diagnostics');
    assert.equal(parallel.success,false);
    assert.match(parallel.error.message,/已有诊断/);
    await clickNav('总览');
    await waitFor(dashboardButton('查看诊断进度'));
    await evaluate(`${dashboardButton('查看诊断进度')}.click()`);
    await waitFor(`${progress} && ${trigger}.disabled`);
    await button('取消诊断');
    await waitFor("document.querySelector('.workspace [role=status]')?.innerText.includes('诊断已取消')");
    assert.equal((await history()).length,0);
    assert.equal((await data('recovery_overview')).pending.batch,pending.batch);
    assert.equal(readFileSync(files[0],'utf8'),'fixture');
    console.log('PASS live progress, cross-page return, concurrent request rejection and cancellation without history or cleanup side effects');
    await evaluate(`${trigger}.click()`);
    await waitForScan('retry');
    assert.equal(await data('cancel_diagnosis',{id:1}),false);
    const image = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(screenshot,Buffer.from(image.data,'base64'));
    await clickNav('硬件监控');
    await waitFor("!document.querySelector('[aria-label=诊断进度]')");
    for (let i=0; i<100 && !(await history()).length;i++) await delay(200);
    await clickNav('性能诊断');
    await waitFor("document.querySelector('.workspace .score-summary')");
    const reports=await history();
    assert.equal(reports.length,1);
    assert.equal(reports[0].report.findings.length,5);
    const temporary=reports[0].report.observations.find(x=>x.name==='临时文件扫描');
    assert.ok(Number(temporary.evidence.match(/目录的 (\d+) 项/)[1]) >= files.length);
    assert.equal((await data('recovery_overview')).pending.batch,pending.batch);
    console.log('PASS stale cancellation rejected, background completion retained one full report on return, earlier cleanup selection intact');
    const db=new DatabaseSync(join(fixturePath,'nexus.sqlite'),{timeout:4000});
    try {
      db.exec("CREATE TRIGGER reject_diagnosis BEFORE INSERT ON diagnostic_results BEGIN SELECT RAISE(ABORT,'diagnosis fixture'); END");
      await evaluate(`${trigger}.click()`);
      await waitFor("document.querySelector('.workspace [role=alert]')?.innerText.includes('diagnosis fixture')");
      assert.equal((await history()).length,1);
      assert.equal(await evaluate(`${trigger}.disabled`),false);
    } finally {
      db.exec('DROP TRIGGER IF EXISTS reject_diagnosis');
      db.close();
    }
    await evaluate(`${trigger}.click()`);
    await waitFor("document.querySelector('.workspace .score-summary')");
    assert.equal((await history()).length,2);
    assert.equal(readFileSync(files[0],'utf8'),'fixture');
    console.log('PASS database failure did not save partial results and retry produced one new report');
    await clickNav('设置');
    const theme="document.querySelector('select[aria-label=主题]')";
    await waitFor(`${theme} && !${theme}.disabled`);
    await evaluate(`{const s=${theme};s.value='light';s.dispatchEvent(new Event('change',{bubbles:true}));}`);
    await waitFor("document.documentElement.dataset.theme==='light'");
    await rpc('Emulation.setDeviceMetricsOverride',{width:760,height:540,deviceScaleFactor:1,mobile:false});
    try {
      await clickNav('性能诊断');
      await waitFor(`${trigger} && !${trigger}.disabled`);
      await evaluate(`${trigger}.click()`);
      await waitForScan('compact');
      assert.ok(await evaluate(`(() => {
        const box=${progress};
        const items=[...box.querySelectorAll('li')];
        return items.length===6 && items[0].offsetTop<items[3].offsetTop &&
          [box,box.querySelector('button'),...items].every(el=>{
            const r=el.getBoundingClientRect();
            return r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight && el.scrollWidth<=el.clientWidth+1;
          });
      })()`));
      const compact = await rpc('Page.captureScreenshot',{format:'png'});
      writeFileSync(screenshot.replace(/\.png$/,'-light.png'),Buffer.from(compact.data,'base64'));
      await waitFor("document.querySelector('.workspace .score-summary')");
      assert.equal((await history()).length,3);
      console.log('PASS light 760x540 live diagnostic stages and cancellation control within the viewport');
    } finally {
      await rpc('Emulation.clearDeviceMetricsOverride');
    }
  } finally {
    for (const file of files) unlinkSync(file);
  }
}
