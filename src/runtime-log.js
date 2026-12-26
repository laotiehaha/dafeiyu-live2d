'use strict';
const fs=require('node:fs');
const path=require('node:path');
const events=[
  'CosyVoice 启动失败','CosyVoice 预热完成','CosyVoice 预热失败','CosyVoice 合成失败，回落 Kokoro',
  '百炼语音合成失败，回落 CosyVoice','SDK 加载失败','加载本地参考音色','模型已加载','模型目录缺少',
  'config incomplete','bridge post failed','委托调度检查失败','播报进度写入失败',
  'config saved','tray icon ok','tray icon EMPTY','warm done','warm','audio-copy-fail','prep-error','鲸语启动失败','语音输入失败','日程语音播报失败','模型已卸载','请求失败','模型加载失败','监听','读取失败','解压失败','气泡','心情','状态','退出','已有实例','HTTP 服务出错','参考录音不存在','启动','DSH 回执不可用','聊天存档写入失败','用量记录写入失败'];
function eventName(message){
  const text=String(message);
  const timing=text.match(/通话插话 · 播放器停声确认=\d{1,9}ms|本地模型加载 \d{1,9} ms|(?:通话|视觉快捷键|快捷键) · [冷热] · 识别=\d{1,9}ms 解码=\d{1,9}ms(?: 松键后收尾=\d{1,9}ms)?|模型已加载 \d{1,9} ms|realtime say synth=\d{1,9}ms/);
  if(timing)return timing[0];
  const synth=text.match(/^合成 [\d.]+s 音频用了 (\d{1,9}) ms/);
  if(synth)return '合成 '+synth[1]+'ms';
  return events.find(name=>text.startsWith(name)) || (/失败|异常|error|fail/i.test(text)?'error':'event');
}
function logger(file,limit=1024*1024){
  let checked=false;
  return message=>{
    try{
      fs.mkdirSync(path.dirname(file),{recursive:true});
      const line='v2 '+new Date().toISOString()+' '+eventName(message)+'\n';
      let size=fs.statSync(file,{throwIfNoEntry:false})?.size||0;
      if(!checked && size){
        const head=Buffer.alloc(3),fd=fs.openSync(file,'r');
        try{fs.readSync(fd,head,0,3,0);}finally{fs.closeSync(fd);}
        if(head.toString()!=='v2 '){
          fs.renameSync(file,file+'.legacy-'+Date.now());
          size=0;
        }
      }
      checked=true;
      if(size+Buffer.byteLength(line)>limit && size)fs.renameSync(file,file+'.v2.1');
      fs.appendFileSync(file,line);
    }catch{} // Diagnostics must never stop playback.
  };
}
module.exports={logger,eventName};
