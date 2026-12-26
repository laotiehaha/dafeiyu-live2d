// Only loaded in the explicitly authorized, throwaway R4 process.
const chat = require('./src/chat');
module.exports = ({loadCfg, modelKey, MOODS, TOUCH_ZONES, lifeVoice, cosyProsody, synthesizeCosy,
  addCosyPause, cosyHealth, ensureCosy, waitCosyReady, beginChatTurn, startMetrics, setChatPhase, finishVoiceInput}) => ({
  async chatSample(content,fetcher,onUsage,trace) {
    const saved=loadCfg().chatConnection;
    return chat.reply(saved,modelKey(saved),[{role:'user',content}],fetcher,Object.keys(MOODS),
      {onUsage,trace,legacyRouting:false,expressiveBeats:true,onSpeech(){}});
  },
  async dialogue(messages,fetcher,context) {
    const saved=loadCfg().chatConnection;
    return chat.reply(saved,modelKey(saved),messages,fetcher,Object.keys(MOODS),context);
  },
  touchSample() {
    const zone=TOUCH_ZONES.head;
    return {text:zone.t[0], emotion:zone.e, tone:zone.tone};
  },
  async voice(reply,state) {
    const profile=lifeVoice(cosyProsody(reply.emotion,reply.tone,loadCfg().cosyVoiceProsody===true),state,reply.emotion,reply.tone);
    const {wav}=await synthesizeCosy(reply.text,profile.conditioning,AbortSignal.timeout(60000),true);
    return {wav:addCosyPause(wav,profile),rate:profile.rate};
  },
  health:cosyHealth, ready:ensureCosy, wait:waitCosyReady,
  async sample() {
    const {wav}=await synthesizeCosy('今天好累啊，陪我坐会儿。','neutral',AbortSignal.timeout(60000),true);
    const pos=wav.indexOf('data')+8, rate=wav.readUInt32LE(24);
    if(pos<8 || wav.readUInt16LE(22)!==1 || wav.readUInt16LE(34)!==16) throw Error('R4 WAV format');
    const out=Buffer.alloc(Math.floor((wav.length-pos)/2*16000/rate)*4);
    for(let i=0;i<out.length/4;i++) out.writeFloatLE(wav.readInt16LE(pos+2*Math.floor(i*rate/16000))/32768,i*4);
    return out;
  },
  async ask(pcm) {
    const turn=beginChatTurn('recording');
    turn.voiceReleasedAt=performance.now();
    startMetrics(turn,'key',turn.voiceReleasedAt);
    setChatPhase(turn,'transcribing');
    await finishVoiceInput(turn,pcm);
  }
});
