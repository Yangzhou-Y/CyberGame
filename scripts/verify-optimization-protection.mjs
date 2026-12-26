import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function verifyOptimizationProtection({fixturePath,screenshot,rpc,evaluate,request,data,waitFor,clickNav,button}) {
  assert.match(basename(fixturePath), /^focused-[a-f0-9]{32}$/);
  const local = join(fixturePath,'local');
  const roaming = join(fixturePath,'roaming');
  assert.equal(process.env.LOCALAPPDATA,local);
  assert.equal(process.env.APPDATA,roaming);
  const cache = join(local,'Vivaldi','User Data','Default','Cache','Cache_Data');
  const files = [join(cache,'f_000011'),join(cache,'f_000012')];
  const disposable = join(local,'Temp','review-safe.tmp');
  const name = 'CyberGame QA.lnk';
  const shortcut = join(roaming,'Microsoft','Windows','Start Menu','Programs','Startup',name);
  const backup = join(fixturePath,'disabled-startup',name);
  const program = join(fixturePath,'vivaldi.exe');
  const protectedFiles = [...files,shortcut,backup];
  const processes = async () => (await data('processes')).some(p=>p.name.toLowerCase()==='vivaldi.exe');
  const running = await processes();
  const restricted = (await data('game_processes')).low_integrity !== false;
  const start = async () => {
    const proc = spawn(program,['-t','127.0.0.1'],{windowsHide:true,stdio:'ignore'});
    await once(proc,'spawn');
    return proc;
  };
  let child;
  const stop = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child,'exit');
    child.kill();
    await exited;
  };
  try {
    for (const file of [disposable,...files,shortcut,backup]) mkdirSync(dirname(file),{recursive:true});
    const old = new Date(Date.now()-3*86400000);
    for (const file of [disposable,...files]) {
      writeFileSync(file,'test '+basename(file),{flag:'wx'});
      utimesSync(file,old,old);
    }
    execFileSync('powershell.exe',['-NoProfile','-Command',
      "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:CYBERGAME_TEST_LINK); $s.TargetPath=Join-Path $env:SystemRoot 'System32\\notepad.exe'; $s.Save()"],
      {windowsHide:true,env:{...process.env,CYBERGAME_TEST_LINK:shortcut}});
    copyFileSync(shortcut,backup);
    const originals = protectedFiles.map(file=>readFileSync(file));
    const assertIntact = () => protectedFiles.forEach((file,index)=>assert.deepEqual(readFileSync(file),originals[index]));
    copyFileSync(join(process.env.SystemRoot,'System32','ping.exe'),program);
    child = await start();
    await clickNav('智能优化');
    await waitFor("document.querySelector('.workspace button.primary')?.textContent==='检查可执行项目'");
    await button('检查可执行项目');
    await waitFor("document.querySelector('[aria-label=批量清理处理方式]')");
    const shot = async path => {
      await delay(250);
      const frame = await rpc('Page.captureScreenshot',{format:'png'});
      writeFileSync(path,Buffer.from(frame.data,'base64'));
    };
    const panel = "document.querySelector('.workspace [aria-label=已保护的项目]')";
    await waitFor(panel);
    const reasons = await evaluate(panel+'.innerText');
    assert.match(reasons,/Vivaldi · 2 个文件/);
    assert.match(reasons,/正在运行/);
    assert.match(reasons,/已有同名备份/);
    assert.match(reasons,/禁止执行/);
    const excluded = "![...document.querySelectorAll('.workspace tbody tr')].some(row=>/Vivaldi|CyberGame QA/.test(row.textContent))";
    assert.ok(await evaluate(excluded));
    await shot(screenshot);
    await evaluate("{const mode=document.querySelector('[aria-label=批量清理处理方式]'); mode.value='delete'; mode.dispatchEvent(new Event('change',{bubbles:true}));}");
    await button('选择全部安全检查');
    await button('查看确认清单');
    await waitFor("document.querySelector('.workspace').innerText.includes('执行所选优化')");
    assert.ok(await evaluate(excluded));
    assert.ok(await evaluate("!document.querySelector('.workspace [aria-label=已保护的项目]')"));
    await clickNav('总览');
    await waitFor("document.querySelector('.hero-actions button')");
    await evaluate("[...document.querySelectorAll('.hero-actions button')].find(b=>b.textContent.trim()==='一键优化').click()");
    const dialog = "document.querySelector('.boost-dialog')";
    await waitFor(dialog+"?.querySelector('[aria-label=已保护的项目]')");
    assert.match(await evaluate(dialog+".querySelector('[aria-label=已保护的项目]').innerText"),/Vivaldi · 2 个文件/);
    await evaluate(dialog+".querySelector('details .boost-toggle input').click()");
    assert.ok(await evaluate(dialog+".querySelector('details').textContent.includes('review-safe.tmp')"));
    assert.ok(await evaluate("!"+dialog+".querySelector('details').textContent.includes('Vivaldi')"));
    await shot(screenshot.replace(/\.png$/,'-dashboard.png'));
    await evaluate("document.querySelector('.boost-dialog > .row.end button:first-child').click()");
    await waitFor("!document.querySelector('.boost-dialog')");
    console.log('PASS protected files and shortcut visible only as exclusions in smart optimization and one-click previews');

    const before = (await data('history')).operations;
    const verifyGroup = (plan,target,rule,count) => {
      const group = plan.blocked.find(item=>item.target===target);
      assert.ok(group,JSON.stringify(plan.blocked));
      assert.equal(group.rule_id,rule);
      assert.equal(plan.rules[rule].level,'BLOCKED');
      assert.equal(group.count,count);
      return group;
    };
    const deny = async (type,args) => {
      const result = await request(type,args);
      assert.equal(result.success,false);
      assert.match(result.error.message,/禁止执行/);
      assert.ok(existsSync(disposable));
      assertIntact();
      assert.deepEqual((await data('history')).operations,before);
    };
    const plan = await data('optimize_preview');
    const cacheGroup=verifyGroup(plan,'Vivaldi','cleanup.protected',2);
    const linkGroup=verifyGroup(plan,name,'startup.protected',1);
    assert.ok(!plan.items.some(item=>files.includes(item.target)||item.target===name));
    const regular = plan.items.find(item=>item.target===disposable).id;
    assert.match(cacheGroup.reason,/正在运行/);
    assert.match(linkGroup.reason,/同名备份/);
    for (const protectedId of [cacheGroup.id,linkGroup.id]) {
      const ids=[regular,protectedId];
      await deny('optimize_run',{batch:plan.batch,ids,mode:'quarantine',confirmed:true});
      await deny('optimize_run',{batch:plan.batch,ids,mode:'delete',confirmed:true,high_risk:{files:ids,pids:[]}});
    }
    const safe = plan.items.find(item=>item.safe).id;
    const checked = await data('optimize_run',{batch:plan.batch,ids:[safe],mode:'quarantine',confirmed:true});
    assert.equal(checked.results.length,1);
    assert.equal(checked.results[0].item.id,safe);
    assertIntact();
    const dashboard = await data('one_click_preview');
    const protectedId = verifyGroup(dashboard,'Vivaldi','cleanup.protected',2).id;
    const approved = dashboard.files.items.find(item=>item.path===disposable).id;
    assert.equal(dashboard.files.count,dashboard.files.items.length);
    assert.equal(dashboard.files.bytes,dashboard.files.items.reduce((n,file)=>n+file.size,0));
    assert.ok(!dashboard.files.items.some(item=>files.includes(item.path)));
    const args={batch:dashboard.batch,mode:'suppress',pids:[],confirmed:true};
    const rejected = [approved,protectedId];
    const snapshot=(await data('history')).operations;
    const result=await request('one_click_run',{...args,files:rejected,high_risk:{files:rejected,pids:[]}});
    assert.equal(result.success,false);
    assert.match(result.error.message,/禁止执行/);
    assert.deepEqual((await data('history')).operations,snapshot);
    assert.ok(existsSync(disposable));
    assertIntact();
    const action=await data('one_click_run',{...args,files:[approved],high_risk:{files:[approved],pids:[]}});
    assert.equal(action.results.length,1);
    assert.equal(action.results[0].outcome.status,'成功');
    assert.equal(existsSync(disposable),false);
    assertIntact();
    console.log('PASS 5 mixed submissions rejected before mutation or audit, both original plans still usable for allowed targets');

    await stop();
    unlinkSync(backup);
    const fresh = await data('optimize_preview');
    assert.ok(fresh.items.some(item=>item.target===name && item.rule_id==='startup.shortcut'));
    assert.ok(!fresh.blocked.some(item=>item.target===name));
    assert.deepEqual(readFileSync(shortcut),originals[2]);
    console.log('PASS removing the test backup conflict restored eligibility after a new preview');
    if (restricted || running) {
      const guard=verifyGroup(fresh,'Vivaldi','cleanup.protected',2);
      assert.match(guard.reason,restricted ? /令牌|正在运行/ : /正在运行/);
      console.log('LIMIT actual owner exit cannot be established on this desktop, both cache files remain blocked');
    } else {
      const rows=files.map(file=>fresh.items.find(item=>item.target===file));
      assert.ok(rows.every(item=>item?.rule_id==='cleanup.browser'));
      child=await start();
      const stale=await data('optimize_run',{batch:fresh.batch,ids:[rows[0].id],mode:'quarantine',confirmed:true});
      assert.equal(stale.results[0].outcome.status,'跳过');
      assert.match(stale.results[0].outcome.detail,/正在运行/);
      await stop();
      const ready=await data('optimize_preview');
      const id=ready.items.find(item=>item.target===files[0]).id;
      const isolated=await data('optimize_run',{batch:ready.batch,ids:[id],mode:'quarantine',confirmed:true});
      assert.equal(isolated.isolated,1);
      const record=(await data('quarantine_list')).find(item=>item.original===files[0]);
      assert.ok(record.available);
      await data('quarantine_manage',{id:record.id,purge:false,confirmed:true});
      console.log('PASS standard token, recheck at execution caught a reopened application, new preview allowed isolation and restore after exit');
    }
    files.forEach((file,i)=>assert.deepEqual(readFileSync(file),originals[i]));
  } finally {
    await stop();
    for (const file of [...protectedFiles,disposable,program]) if (existsSync(file)) unlinkSync(file);
  }
}
