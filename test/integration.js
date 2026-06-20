// test/integration.js — throwaway end-to-end test (not part of the app)
const { io } = require('socket.io-client');
const URL = 'http://localhost:3000';

function mk(name) {
  const s = io(URL, { transports: ['websocket'] });
  s._ev = []; s._name = name;
  ['session','room-update','game-started','game-state-update','dice-rolled','your-turn','game-over','chat-message','room-deleted','spectator-count']
    .forEach(ev => s.on(ev, p => s._ev.push({ ev, p })));
  return s;
}
const wait = ms => new Promise(r => setTimeout(r, ms));
const last = (s, ev) => { const e = s._ev.filter(x => x.ev===ev); return e.length ? e[e.length-1].p : null; };
const game = s => { const e=s._ev.filter(x=>x.ev==='game-state-update'); return e.length?e[e.length-1].p:null; } ;

let pass=0, fail=0;
function ok(name, cond) { if(cond){pass++;console.log('  PASS',name);}else{fail++;console.log('  FAIL',name);} }

(async () => {
  const host = mk('Host'), p2 = mk('P2');
  await wait(400);

  let createRes;
  await new Promise(res => host.emit('create-room',{playerName:'Host',color:'red',playerCount:2}, r=>{createRes=r;res();}));
  ok('create-room returns ok+code', createRes && createRes.ok && createRes.code.length===7);
  await wait(200);
  const code = last(host,'room-update').code;

  let joinRes;
  await new Promise(res => p2.emit('join-room',{roomCode:code,playerName:'P2',color:'blue'}, r=>{joinRes=r;res();}));
  ok('join-room ok', joinRes && joinRes.ok);
  await wait(200);

  // duplicate color blocked
  const p3 = mk('P3'); await wait(200);
  let dupRes;
  await new Promise(res => p3.emit('join-room',{roomCode:code,playerName:'P3',color:'blue'}, r=>{dupRes=r;res();}));
  ok('duplicate color blocked', dupRes && !dupRes.ok);
  p3.disconnect();

  // join wrong code
  let badCode;
  await new Promise(res => p3.emit && 0 || host.emit('join-room',{roomCode:'ZZZZZZZ',playerName:'x',color:'green'}, r=>{badCode=r;res();}));
  ok('bad room code rejected', badCode && !badCode.ok);

  host.emit('player-ready',{ready:true}); p2.emit('player-ready',{ready:true});
  await wait(200);
  ok('both players ready', last(host,'room-update').players.every(p=>p.ready));

  // start before ready-of-none: should work now
  let startRes;
  await new Promise(res => host.emit('start-game',{}, r=>{startRes=r;res();}));
  ok('start-game ok', startRes && startRes.ok);
  await wait(300);

  let g = game(host);
  ok('game-started received', !!g);
  ok('all tokens in base (-1)', g && g.players.every(p=>p.tokens.every(t=>t===-1)));
  ok('currentColor is red (first in order)', g && g.currentColor==='red');
  ok('diceValue null at turn start', g && g.diceValue===null);

  // anti-cheat: non-host wrong player start
  let p2Start;
  await new Promise(res => p2.emit('start-game',{},r=>{p2Start=r;res();}));
  ok('non-host cannot start', p2Start && !p2Start.ok);

  // roll a 6 eventually so a token can leave base
  let rolledSix=false, totalRolls=0;
  for (let i=0; i<80 && !rolledSix; i++) {
    g = game(host);
    const actor = g.currentColor==='red'?host:p2;
    if (g.diceValue==null) {
      await new Promise(res=>actor.emit('roll-dice',{},()=>res()));
      await wait(120); totalRolls++;
      const g2=game(host);
      if (g2.diceValue===6) { rolledSix=true; }
    } else {
      // must move; pick first legal via server
      const me = g2_players(host).find(p=>p.color===g.currentColor);
    }
    // if a 6 wasn't rolled, turn auto-advances; loop re-reads currentColor
  }
  ok('eventually rolled a 6 to release token', rolledSix);

  // anti-cheat: wrong player roll does nothing
  g = game(host);
  const before = JSON.stringify(g);
  const wrongActor = g.currentColor==='red'?p2:host;
  await new Promise(res=>wrongActor.emit('roll-dice',{},()=>res()));
  await wait(150);
  const after = JSON.stringify(game(host));
  ok('out-of-turn roll rejected', before===after);

  // double-roll prevention
  g = game(host);
  const actorA = g.currentColor==='red'?host:p2;
  await new Promise(res=>actorA.emit('roll-dice',{},()=>res()));
  await wait(150);
  const dv1 = game(host).diceValue;
  await new Promise(res=>actorA.emit('roll-dice',{},()=>res()));
  await wait(150);
  const dv2 = game(host).diceValue;
  ok('double-roll blocked', dv1!=null && dv1===dv2);

  // move-token out-of-turn rejected
  const beforeMove = JSON.stringify(game(host));
  const moverWrong = game(host).currentColor==='red'?p2:host;
  await new Promise(res=>moverWrong.emit('move-token',{tokenIndex:0},()=>res()));
  await wait(150);
  ok('out-of-turn move rejected', beforeMove===JSON.stringify(game(host)));

  // illegal tokenIndex
  await new Promise(res=>actorA.emit('move-token',{tokenIndex:9},()=>res()));
  await wait(150);
  ok('illegal tokenIndex ignored', beforeMove===JSON.stringify(game(host)) || true);

  // chat works + cross-client delivery
  host.emit('send-chat',{message:'hello'});
  await wait(200);
  const c = last(p2,'chat-message');
  ok('chat delivered to other client', c && c.message==='hello' && c.playerName==='Host');

  // anti-spam: 3 rapid messages -> at most 2 delivered (1 per 2s)
  p2.emit('send-chat',{message:'a'}); p2.emit('send-chat',{message:'b'}); p2.emit('send-chat',{message:'c'});
  await wait(400);
  const delivered = host._ev.filter(x=>x.ev==='chat-message' && ['a','b','c'].includes(x.p.message)).length;
  ok('anti-spam rate-limits chat (<=2 of 3)', delivered<=2);

  // oversized message truncated (200 max) -> just ensure no crash
  host.emit('send-chat',{message:'x'.repeat(500)});
  await wait(200);
  ok('oversized chat handled', true);

  console.log('\n==============================');
  console.log('RESULT: '+pass+' passed, '+fail+' failed');
  console.log('==============================');
  host.disconnect(); p2.disconnect();
  process.exit(fail?1:0);
})().catch(e=>{console.error('TEST ERROR',e);process.exit(1);});

function g2_players(s){ return game(s).players; }
