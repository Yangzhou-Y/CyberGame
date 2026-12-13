import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Run only against a fresh profile created by verify-windows.ps1 -Walkthrough.
export async function walkthrough({rpc,evaluate,data,waitFor,clickNav,button,output}) {
  const root = dirname(process.env.LOCALAPPDATA);
  assert.match(basename(root), /^focused-[a-f0-9]{32}$/);
  assert.equal(process.env.LOCALAPPDATA,join(root,'local'));
  assert.equal(dirname(output),dirname(root));
  const file = join(root,'local','Temp','CyberGame-demo.tmp');
  const payload = randomBytes(512);
  writeFileSync(file,payload,{flag:'wx'});
  const old = new Date(Date.now()-3*86400000);
  utimesSync(file,old,old);
  const {host} = await data('overview');
  assert.match(host.version,/^\d+\.\d+\.\d+$/);
  const shots = [];
  async function capture(title,detail) {
    await delay(500);
    const {data:image} = await rpc('Page.captureScreenshot',{format:'png'});
    shots.push({title,detail,image});
    console.log('PASS',title);
  }
  await rpc('Emulation.setDeviceMetricsOverride',{width:1280,height:820,deviceScaleFactor:1,mobile:false});
  await waitFor("document.querySelector('.metric strong')?.textContent.includes('%')");
  await capture('设备总览','读取本机 CPU、内存、系统盘与网络数据。页面底部显示最近一次采样时间。');
  for (const name of ['一键优化','Boost 模式']) {
    await evaluate(`[...document.querySelectorAll('.hero-actions button')].find(b=>b.textContent.trim()===${JSON.stringify(name)}).click()`);
    await waitFor("document.querySelector('.boost-dialog .boost-warn')",30000);
    assert.equal(await evaluate("document.querySelectorAll('.boost-dialog details input:checked').length"),0);
    await capture(name,name==='一键优化'?'查看优化建议与风险说明后取消。此处没有执行清理或调整进程。':'预览电源与后台进程选项后取消。此处没有切换电源方案。');
    await evaluate("document.querySelector('.boost-dialog > .row.end button:first-child').click()");
    await waitFor("!document.querySelector('.boost-dialog')");
  }
  await clickNav('性能诊断');
  await waitFor("document.querySelector('.workspace .primary')");
  await evaluate("document.querySelector('.workspace .primary').click()");
  await waitFor("document.querySelector('.score-summary')",30000);
  await capture('只读诊断','查看诊断评分和证据。当前测试目录内有一个专门准备的临时文件。');
  await clickNav('垃圾清理');
  await waitFor("document.querySelector('[aria-label=扫描范围]')");
  await evaluate("(()=>{const s=document.querySelector('[aria-label=扫描范围]');s.value='temporary';s.dispatchEvent(new Event('change',{bubbles:true}))})()");
  await button('扫描文件');
  const selector = JSON.stringify(`input[aria-label=${JSON.stringify('选择 '+file)}]`);
  await waitFor(`document.querySelector(${selector})`,30000);
  await evaluate(`document.querySelector(${selector}).click()`);
  const checked = "[...document.querySelectorAll('.workspace input:checked')].map(x=>x.getAttribute('aria-label'))";
  assert.deepEqual(await evaluate(checked),['选择 '+file]);
  await capture('选择测试文件','只选中本次创建的 512 字节文件。隔离操作保留文件内容，仍会占用磁盘空间。');
  await button('隔离所选文件');
  const confirm = "document.querySelector('[role=alertdialog] .primary')";
  await waitFor(confirm);
  assert.deepEqual(readFileSync(file),payload);
  assert.deepEqual(await evaluate(checked),['选择 '+file]);
  await evaluate(confirm+'.click()');
  await waitFor("document.querySelector('.workspace').textContent.includes('1 项已隔离')");
  const entries = await data('quarantine_list');
  assert.equal(entries.length,1);
  assert.equal(entries[0].original,file);
  assert.ok(entries[0].available && !existsSync(file));
  await button('打开恢复中心');
  await waitFor("[...document.querySelectorAll('.workspace button')].some(b=>b.textContent==='恢复原路径'&&!b.disabled)");
  await evaluate("document.querySelector('.workspace').scrollTop=99999");
  await capture('检查隔离记录','原路径下的测试文件已移走。恢复中心记录了文件大小、隔离时间与可用操作。');
  await button('恢复原路径');
  await waitFor(confirm);
  assert.ok(await evaluate("document.querySelector('[role=alertdialog]').innerText.includes("+JSON.stringify(file)+")"));
  await evaluate(confirm+'.click()');
  await waitFor("document.querySelector('.workspace').innerText.includes('已恢复到原路径')");
  assert.deepEqual(readFileSync(file),payload);
  const record = (await data('history')).operations.find(op=>op.target===file && op.action==='隔离清理文件');
  assert.deepEqual(record?.recovery,{id:entries[0].id,state:'restored'});
  await evaluate("document.querySelector('.workspace').scrollTop=99999");
  await capture('还原并核对','文件已回到原路径，512 字节逐一核对一致。操作历史中的隔离记录已更新为已恢复。');
  const hash = createHash('sha256').update(payload).digest('hex');
  writeFileSync(output,render(shots,host.version,hash),{flag:'wx'});
  console.log('PASS restored file SHA-256',hash);
}

function render(shots,version,hash) {
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>CyberGame ${version} · 实机演示</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f3fa;color:#271734;font:16px/1.6 "Segoe UI","Microsoft YaHei",sans-serif}
main{max-width:1640px;margin:auto;padding:clamp(14px,3vw,48px)}
header,footer,.controls{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
header{margin-bottom:24px}strong{font-size:23px;font-weight:850;letter-spacing:-1px}small,footer{color:#664f74;font-size:13px}
article{display:grid;grid-template-columns:minmax(230px,22%) 1fr;gap:26px}section{display:flex;flex-direction:column}
nav{display:grid;gap:4px}button{border:0;font:inherit;cursor:pointer;background:none;color:inherit;padding:10px 14px;border-radius:12px}
nav button{text-align:left}button span{font:14px monospace;opacity:.8;margin-right:16px}
button:hover{background:#e9dff4}button[aria-current=true],#next{background:#593481;color:white}button:disabled{opacity:.4;cursor:default}
h1{font-size:23px;margin:24px 0 0}p{margin:8px 0 20px;color:#584265;font-size:15px}.controls{margin-top:auto}
figure{margin:0;align-self:center;min-width:0}img{display:block;width:100%;border-radius:16px;box-shadow:0 10px 32px #40235c1c;cursor:zoom-in}
footer{margin-top:24px;overflow-wrap:anywhere;border-top:1px solid #dcd1e7;padding-top:15px}code{font-size:12px}
dialog{border:none;padding:0;max-width:98vw;border-radius:16px}dialog::backdrop{background:#1a0f28dc}dialog img{width:auto;max-width:98vw;max-height:94vh;cursor:zoom-out}
@media(max-width:900px){article{display:flex;flex-direction:column-reverse;gap:16px}nav{display:flex;overflow:auto;white-space:nowrap}nav button{font-size:14px}h1{margin-top:14px}}
</style>
<main><header><strong>CyberGame <small>v${version}</small></strong><small>Windows 实机演示　·　${new Date().toLocaleDateString('zh-CN')}　·　离线截图</small></header>
<article><section><nav aria-label="演示步骤">${shots.map(({title},i)=>'<button><span>0'+(i+1)+'</span>'+title+'</button>').join('')}</nav>
<div aria-live="polite"><h1></h1><p></p></div>
<div class="controls"><button id="prev">← 上一步</button><button id="next">下一步 →</button></div></section>
<figure>${shots.map(({title,image},i)=>'<img '+(i?'style="display:none"':'')+' tabindex="0" role="button" alt="放大查看'+title+'" src="data:image/png;base64,'+image+'">').join('')}</figure></article>
<footer><span>← → 切换步骤　·　点击截图放大　·　仅回看，不会操作系统</span><code>文件还原前后 SHA-256 一致　${hash}</code></footer></main>
<dialog aria-label="放大截图"><img alt="关闭放大截图"></dialog>
<script>
const steps=${JSON.stringify(shots.map(({title,detail})=>[title,detail]))};
const tabs=[...document.querySelectorAll('nav button')],pics=[...document.querySelectorAll('figure img')];
const prev=document.getElementById('prev'),next=document.getElementById('next'),dialog=document.querySelector('dialog');
let index=0;
function show(i){
 index=Math.min(steps.length-1,Math.max(0,i));
 tabs.forEach((b,k)=>{b.setAttribute('aria-current',String(k===index));pics[k].style.display=k===index?'block':'none'});
 document.querySelector('h1').textContent=steps[index][0];document.querySelector('p').textContent=steps[index][1];
 prev.disabled=index===0;next.textContent=index===steps.length-1?'回到开头 ↺':'下一步 →';
 if(tabs[index].parentNode.scrollWidth>tabs[index].parentNode.clientWidth)tabs[index].scrollIntoView({block:'nearest',inline:'nearest'});
}
tabs.forEach((b,i)=>b.onclick=()=>show(i));
pics.forEach(img=>{img.onclick=()=>{dialog.querySelector('img').src=img.src;dialog.showModal()};img.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();img.click()}}});
dialog.onclick=()=>dialog.close();prev.onclick=()=>show(index-1);next.onclick=()=>show((index+1)%steps.length);
document.onkeydown=e=>{if(!dialog.open&&e.key==='ArrowRight')show(index+1);if(!dialog.open&&e.key==='ArrowLeft')show(index-1)};
show(0);
</script></html>`;
}
