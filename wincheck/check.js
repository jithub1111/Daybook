const { _electron } = require('playwright-core'); const { execFileSync, spawn } = require('child_process'); const path=require('path'),fs=require('fs'),os=require('os');
const w=(...a)=>execFileSync('powershell',['-NoProfile','-ExecutionPolicy','Bypass','-File','wincheck/w.ps1',...a.map(String)]).toString().trim(); const s=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{const app=await _electron.launch({args:['.'],executablePath:require('electron'),env:{...process.env,DAYBOOK_DATA_DIR:fs.mkdtempSync(path.join(os.tmpdir(),'dbk-'))}});
const m=await app.firstWindow();await m.waitForSelector('#entry');await m.evaluate(()=>daybook.windows.newMain());await s(2500);
console.log('screen',await app.evaluate(({BrowserWindow,screen})=>{const [a,b]=BrowserWindow.getAllWindows().sort((x,y)=>x.id-y.id);a.setBounds({x:0,y:0,width:390,height:600});b.setBounds({x:400,y:120,width:500,height:450});return screen.getPrimaryDisplay().workArea}));
await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach((w,i)=>{w.webContents.executeJavaScript('document.title="DB"+'+w.id)}));
spawn('notepad.exe',{detached:true});await s(4000);w('mv');await s(300);w('click',600,300);await s(800);console.log('fg notepad:',w('fg'));console.log('before click:',w('z'));
w('click',150,300);await s(900);console.log('after clicking left Daybook:',w('z'));console.log('fg:',w('fg'));
w('click',930,300);await s(800);console.log('fg notepad again:',w('fg'),'|',w('z'));
w('quick');await s(3500);console.log('after shortcut fg:',w('fg'),'|',w('z'));
const q=app.windows().find(x=>x.url().includes('quick'));console.log('quick window',!!q,'focused',q&&await q.evaluate(()=>[document.hasFocus(),document.activeElement.id]));
if(q){await q.fill('#entry','from notepad');await q.press('#entry','Enter');await s(1200);console.log('after Enter fg:',w('fg'),'|',w('z'));console.log(await m.evaluate(async()=>(await daybook.notes.list()).map(l=>l.text)));
w('quick');await s(1500);console.log('second time fg focused',await q.evaluate(()=>[document.hasFocus(),document.activeElement.id,innerWidth,innerHeight]));await q.press('#entry','Escape');await s(1000);console.log('after Esc fg:',w('fg'),'|',w('z'))}
await app.close();process.exit(0)})().catch(e=>{console.error(e);process.exit(1)});
