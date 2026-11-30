
{
const CORE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd/';
const WASM_SIZE = 32232419;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const base = n => n.replace(/\.[^.]+$/, '') || 'arquivo';
const mb = b => (b / 1048576).toLocaleString('pt-BR', {maximumFractionDigits: b < 10485760 ? 1 : 0}) + ' MB';
const tm = s => { if (!(s >= 0)) return ''; s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
const store = { get(k, d) { try { const v = localStorage.getItem('conv.' + k); return v == null ? d : v; } catch { return d; } }, set(k, v) { try { localStorage.setItem('conv.' + k, v); } catch {} } };

/* ---------- motor (FFmpeg WebAssembly num worker próprio) ---------- */
function workerMain() {
  let core = null;
  self.onmessage = async (ev) => {
    const { id, type, args } = ev.data; let res = null, tr = [];
    try {
      if (type === 'load') {
        core = await createFFmpegCore({ wasmBinary: args.wasm });
        core.setLogger(d => self.postMessage({ type: 'log', msg: d.message }));
        core.setProgress(() => {});
      } else if (!core) { throw new Error('motor não carregado'); }
      else if (type === 'exec') { core.setTimeout(-1); core.exec(...args.argv); res = core.ret; core.reset(); }
      else if (type === 'write') core.FS.writeFile(args.path, args.data);
      else if (type === 'read') { res = core.FS.readFile(args.path); tr = [res.buffer]; }
      else if (type === 'rm') { try { core.FS.unlink(args.path); } catch (e) {} }
      else if (type === 'mount') { try { core.FS.mkdir(args.dir); } catch (e) {} core.FS.mount(core.FS.filesystems.WORKERFS, { files: args.files }, args.dir); }
      else if (type === 'unmount') { try { core.FS.unmount(args.dir); } catch (e) {} try { core.FS.rmdir(args.dir); } catch (e) {} }
      self.postMessage({ id, ok: true, res }, tr);
    } catch (e) { self.postMessage({ id, ok: false, err: String(e && e.message || e) }); }
  };
}

function setEngine(s, txt, p) {
  $('engine').dataset.s = s; $('engTxt').textContent = txt;
  if (p != null) $('engBar').style.width = Math.round(p * 100) + '%';
  $('engRetry').hidden = s !== 'err';
}
/* O núcleo do FFmpeg vai embutido no próprio worker e o .wasm vai por mensagem:
   assim funciona tanto aberto direto do computador (file://) quanto hospedado. */
async function download(url, onp) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  if (!r.body || !onp) return r.arrayBuffer();
  const rd = r.body.getReader(), parts = []; let got = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; onp(got); }
  return new Blob(parts).arrayBuffer();
}
const E = {
  w: null, urls: null, seq: 0, pend: new Map(), log: null, ready: null,
  start() {
    this.ready = (async () => {
      if (!this.urls) {
        setEngine('load', 'Baixando o motor de conversão…', 0);
        const coreJS = new TextDecoder().decode(await download(CORE + 'ffmpeg-core.js'));
        const wasm = await download(CORE + 'ffmpeg-core.wasm', g => setEngine('load', `Baixando o motor · ${mb(g)} de 31 MB`, Math.min(1, g / WASM_SIZE)));
        const worker = URL.createObjectURL(new Blob([coreJS, '\n;(' + workerMain.toString() + ')()'], { type: 'text/javascript' }));
        this.urls = { worker, wasm };
      }
      setEngine('load', 'Ligando o motor…', 1);
      const w = this.w = new Worker(this.urls.worker);
      w.onmessage = e => this.msg(e.data);
      const wasm = this.urls.wasm.slice(0);
      await this.call('load', { wasm }, [wasm]);
      setEngine('ok', 'Motor pronto');
    })();
    this.ready.catch(() => setEngine('err', 'Não consegui carregar o motor. Confira a internet e tente de novo.', 0));
    return this.ready;
  },
  msg(d) {
    if (d.type === 'log') { if (this.log) this.log(d.msg); return; }
    const p = this.pend.get(d.id); if (!p) return;
    this.pend.delete(d.id); d.ok ? p.res(d.res) : p.rej(new Error(d.err));
  },
  call(type, args = {}, tr = []) {
    return new Promise((res, rej) => { const id = ++this.seq; this.pend.set(id, { res, rej }); this.w.postMessage({ id, type, args }, tr); });
  },
  kill() {
    if (this.w) this.w.terminate(); this.w = null;
    for (const p of this.pend.values()) p.rej(Object.assign(new Error('cancelado'), { cancel: true }));
    this.pend.clear(); this.start();
  }
};
$('engRetry').onclick = () => E.start();

let chain = Promise.resolve();
function exclusive(fn) { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; }

function friendly(tail, ret) {
  const t = tail.join('\n');
  if (/matches no streams|does not contain any stream/i.test(t)) return 'Esse arquivo não tem faixa de áudio.';
  if (/Invalid data found|could not find codec parameters|moov atom not found|Error opening input/i.test(t)) return 'Arquivo não reconhecido ou corrompido.';
  const last = [...tail].reverse().find(l => l.trim() && !/^\s*(frame|size)=/.test(l)) || '';
  return 'A conversão falhou' + (last ? ': ' + last.trim().slice(0, 160) : ` (código ${ret})`);
}
function errText(e) {
  const m = String(e && e.message || e);
  if (/OOM|memory|Cannot enlarge/i.test(m)) return 'Arquivo grande demais para converter no navegador.';
  return m;
}
async function runFF({ argv, out, dur, onp, inputs = [], writes = [], measure = null }) {
  await E.ready;
  const w = E.w, tail = []; let logDur = 0, tmax = 0, main = !measure;
  E.log = m => {
    tail.push(m); if (tail.length > 80) tail.shift();
    const d = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(m);
    if (d) logDur = Math.max(logDur, +d[1] * 3600 + +d[2] * 60 + +d[3]);
    const t = /time=\s*(\d+):(\d+):([\d.]+)/.exec(m); if (!t) return;
    const v = +t[1] * 3600 + +t[2] * 60 + +t[3], D = dur || logDur; tmax = Math.max(tmax, v);
    if (main && D && onp) onp(Math.min(1, v / D));
  };
  const exec = a => E.call('exec', { argv: a }).catch(err => { if (!err.cancel) E.kill(); throw err; });
  try {
    for (const x of writes) await E.call('write', x, [x.data.buffer]);
    for (const i of inputs) await E.call('mount', { dir: i.dir, files: [i.file] });
    let exact = null;
    if (measure) { /* decodifica o áudio uma vez para saber a duração exata */
      if (await exec(measure) === 0 && tmax > 0) exact = dur = tmax;
      main = true; tail.length = 0; tmax = 0; logDur = 0;
    }
    const ret = await exec(typeof argv === 'function' ? argv(exact) : argv);
    if (ret !== 0) throw new Error(friendly(tail, ret));
    return await E.call('read', { path: out });
  } finally {
    E.log = null;
    if (E.w === w) {
      for (const i of inputs) E.call('unmount', { dir: i.dir }).catch(() => {});
      for (const x of writes) E.call('rm', { path: x.path }).catch(() => {});
      E.call('rm', { path: out }).catch(() => {});
    }
  }
}
function probeDur(file) {
  return new Promise(res => {
    const isV = /^video/.test(file.type) || /\.(mp4|mov|mkv|webm|avi)$/i.test(file.name);
    const m = document.createElement(isV ? 'video' : 'audio'), u = URL.createObjectURL(file); let fin = false;
    const done = d => { if (fin) return; fin = true; URL.revokeObjectURL(u); m.removeAttribute('src'); res(isFinite(d) && d > 0 ? d : null); };
    m.preload = 'metadata'; m.onloadedmetadata = () => done(m.duration); m.onerror = () => done(null);
    setTimeout(() => done(null), 8000); m.src = u;
  });
}

/* ---------- controles segmentados ---------- */
function seg(id, def, on) {
  const el = $(id); let v = store.get(id, def);
  if (!el.querySelector(`[data-v="${v}"]`)) v = def;
  const paint = () => el.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === v));
  el.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; v = b.dataset.v; store.set(id, v); paint(); on && on(v); });
  paint(); return () => v;
}

/* ---------- abas ---------- */
function showTab(k) {
  for (const x of ['a', 'b']) { $('tab-' + x).setAttribute('aria-selected', x === k); $('pane-' + x).hidden = x !== k; }
  store.set('tab', k);
}
$('tab-a').onclick = () => showTab('a'); $('tab-b').onclick = () => showTab('b');
document.querySelector('.tabs').addEventListener('keydown', e => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const k = $('pane-a').hidden ? 'a' : 'b'; showTab(k); $('tab-' + k).focus();
});
showTab(store.get('tab', 'a') === 'b' ? 'b' : 'a');
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => e.preventDefault());

/* ---------- Vídeo → MP3 ---------- */
const kbps = seg('kbps', '192');
const Q = []; let uid = 0, pumping = false;
const player = new Audio(); let playing = null;
const ICON = {
  wait: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  run: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M4 12h2M8 8v8M12 5v14M16 9v6M20 11v2"/></svg>',
  done: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>',
  err: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.01"/></svg>'
};
ICON.cancel = ICON.err;

function addFiles(files) {
  for (const f of files) {
    const it = { id: ++uid, file: f, state: 'wait', p: 0, dur: null, out: null, size: 0, err: '' };
    Q.push(it);
    const li = document.createElement('li'); li.className = 'row'; li.id = 'r' + it.id; $('queue').append(li); paint(it);
    probeDur(f).then(d => { it.dur = d; if (it.state !== 'run') paint(it); });
  }
  summary(); pump();
}
function paint(it) {
  const li = $('r' + it.id); if (!li) return;
  li.dataset.s = it.state;
  const info = [mb(it.file.size), tm(it.dur)].filter(Boolean).join(' · ');
  const sub = {
    wait: `${info} · na fila`, run: `${info} · convertendo… ${Math.round(it.p * 100)}%`,
    done: `MP3 pronto · ${mb(it.size)}${it.dur ? ' · ' + tm(it.dur) : ''}`, err: it.err, cancel: 'Cancelado'
  }[it.state];
  const name = base(it.file.name) + '.mp3';
  const acts = {
    wait: `<button class="btn" data-a="rm">Remover</button>`,
    run: `<button class="btn" data-a="cancel">Cancelar</button>`,
    done: `<button class="btn" data-a="play">${playing === it ? 'Pausar' : 'Ouvir'}</button><a class="btn pri" href="${it.out}" download="${esc(name)}">Baixar MP3</a><button class="btn icon" data-a="rm" aria-label="Tirar da lista">✕</button>`,
    err: `<button class="btn" data-a="retry">Tentar de novo</button><button class="btn icon" data-a="rm" aria-label="Tirar da lista">✕</button>`
  };
  acts.cancel = acts.err;
  li.innerHTML = `<div class="ic">${ICON[it.state]}</div><div><div class="nm" title="${esc(it.file.name)}">${esc(it.state === 'done' ? name : it.file.name)}</div><div class="sub">${esc(sub)}</div><div class="pbar"><i style="width:${Math.round(it.p * 100)}%"></i></div></div><div class="acts">${acts[it.state]}</div>`;
}
function paintP(it) {
  const li = $('r' + it.id); if (!li) return;
  li.querySelector('.pbar i').style.width = Math.round(it.p * 100) + '%';
  li.querySelector('.sub').textContent = `${[mb(it.file.size), tm(it.dur)].filter(Boolean).join(' · ')} · convertendo… ${Math.round(it.p * 100)}%`;
}
function summary() {
  const done = Q.filter(x => x.state === 'done').length, left = Q.filter(x => x.state === 'wait' || x.state === 'run').length;
  $('qhead').hidden = !Q.length; $('emptyA').hidden = !!Q.length;
  $('qcount').textContent = left ? `Convertendo ${left} de ${Q.length}` : `${done} de ${Q.length} pronto${Q.length > 1 ? 's' : ''}`;
  $('dlAll').hidden = done < 2;
}
async function pump() {
  if (pumping) return; pumping = true;
  try { let it; while ((it = Q.find(x => x.state === 'wait'))) await convert(it); } finally { pumping = false; }
}
async function convert(it) {
  try {
    const data = await exclusive(async () => {
      if (it.state !== 'wait') throw Object.assign(new Error('removido'), { cancel: true });
      it.state = 'run'; it.p = 0; paint(it); summary();
      const dir = '/a' + it.id, b = kbps();
      return runFF({
        inputs: [{ dir, file: it.file }], out: '/saida.mp3', dur: it.dur, onp: p => { it.p = p; paintP(it); },
        argv: ['-hide_banner', '-i', `${dir}/${it.file.name}`, '-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-b:a', b + 'k', '-ar', '44100', '-map_metadata', '0', '-id3v2_version', '3', '-y', '/saida.mp3']
      });
    });
    it.out = URL.createObjectURL(new Blob([data], { type: 'audio/mpeg' })); it.size = data.length; it.state = 'done';
  } catch (e) {
    if (!Q.includes(it)) return;
    if (e.cancel) it.state = 'cancel'; else { it.state = 'err'; it.err = errText(e); }
  }
  paint(it); summary();
}
function removeItem(it) {
  if (playing === it) { player.pause(); playing = null; }
  if (it.out) URL.revokeObjectURL(it.out);
  Q.splice(Q.indexOf(it), 1); $('r' + it.id)?.remove(); summary();
}
$('queue').addEventListener('click', e => {
  const b = e.target.closest('[data-a]'); if (!b) return;
  const it = Q.find(x => 'r' + x.id === b.closest('.row').id); if (!it) return;
  const a = b.dataset.a;
  if (a === 'rm') { if (it.state === 'run') return; it.state = 'removed'; removeItem(it); }
  else if (a === 'cancel') E.kill();
  else if (a === 'retry') { it.state = 'wait'; it.p = 0; paint(it); summary(); pump(); }
  else if (a === 'play') {
    const prev = playing;
    if (playing === it) { player.pause(); playing = null; }
    else { player.src = it.out; player.play().catch(() => {}); playing = it; }
    if (prev && prev !== it) paint(prev); paint(it);
  }
});
player.onended = () => { const p = playing; playing = null; if (p) paint(p); };
$('dlAll').onclick = async () => {
  for (const it of Q.filter(x => x.state === 'done')) { $('r' + it.id).querySelector('a[download]').click(); await new Promise(r => setTimeout(r, 400)); }
};
$('clearDone').onclick = () => Q.filter(x => x.state === 'done' || x.state === 'cancel' || x.state === 'err').forEach(removeItem);
$('inA').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
const dz = $('dropA');
dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('over'); });
dz.addEventListener('dragleave', () => dz.classList.remove('over'));
dz.addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); dz.classList.remove('over'); addFiles([...e.dataTransfer.files]); });
$('pane-a').addEventListener('drop', e => { e.preventDefault(); addFiles([...e.dataTransfer.files]); });

/* ---------- MP3 → vídeo com capa ---------- */
const S = { audio: null, adur: null, img: null, imgURL: null, fromMp3: false, busy: false, out: null };
const FMT = { sq: [1080, 1080], h: [1920, 1080], v: [1080, 1920] };
const fmt = seg('fmt', 'orig', changed), fit = seg('fit', 'blur', changed), fps = seg('fps', '1', changed), akbps = seg('akbps', '192', changed);
const cv = $('cv');

function dims() {
  if (fmt() !== 'orig') return FMT[fmt()];
  if (!S.img) return FMT.sq;
  let w = S.img.naturalWidth, h = S.img.naturalHeight, L = Math.max(w, h);
  const k = L < 1080 ? 1080 / L : Math.min(1, 1920 / L);
  return [Math.max(2, Math.round(w * k / 2) * 2), Math.max(2, Math.round(h * k / 2) * 2)];
}
function drawImg(c, img, W, H, k, over = 1) {
  const w = img.naturalWidth * k * over, h = img.naturalHeight * k * over;
  c.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
}
function draw() {
  const [W, H] = dims(); cv.width = W; cv.height = H;
  const c = cv.getContext('2d'); c.imageSmoothingQuality = 'high';
  $('dims').textContent = `${W} × ${H}`;
  if (!S.img) return drawDisc(c, W, H);
  const img = S.img, iw = img.naturalWidth, ih = img.naturalHeight, f = fit();
  if (f === 'fill') return drawImg(c, img, W, H, Math.max(W / iw, H / ih));
  c.fillStyle = '#000'; c.fillRect(0, 0, W, H);
  if (f === 'blur') {
    const k = Math.max(W / iw, H / ih);
    if ('filter' in c) { c.filter = `blur(${Math.round(Math.max(W, H) / 28)}px) brightness(.62) saturate(1.15)`; drawImg(c, img, W, H, k, 1.2); c.filter = 'none'; }
    else {
      const t = document.createElement('canvas'); t.width = 32; t.height = Math.max(1, Math.round(32 * H / W));
      const tc = t.getContext('2d'); drawImg(tc, img, t.width, t.height, Math.max(t.width / iw, t.height / ih));
      c.drawImage(t, 0, 0, W, H); c.fillStyle = 'rgba(0,0,0,.38)'; c.fillRect(0, 0, W, H);
    }
  }
  drawImg(c, img, W, H, Math.min(W / iw, H / ih));
}
function drawDisc(c, W, H) {
  c.fillStyle = '#151515'; c.fillRect(0, 0, W, H);
  const m = Math.min(W, H), r = m * .3, cx = W / 2, cy = H / 2 - m * .07;
  c.fillStyle = '#060606'; c.beginPath(); c.arc(cx, cy, r, 0, 7); c.fill();
  c.strokeStyle = 'rgba(255,255,255,.08)'; c.lineWidth = Math.max(1, m / 500);
  for (let k = .42; k < .97; k += .055) { c.beginPath(); c.arc(cx, cy, r * k, 0, 7); c.stroke(); }
  c.fillStyle = '#ff4f1f'; c.beginPath(); c.arc(cx, cy, r * .33, 0, 7); c.fill();
  c.fillStyle = '#151515'; c.beginPath(); c.arc(cx, cy, r * .035, 0, 7); c.fill();
  const g = c.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  g.addColorStop(0, 'rgba(255,255,255,.13)'); g.addColorStop(.45, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(255,255,255,.05)');
  c.fillStyle = g; c.beginPath(); c.arc(cx, cy, r, 0, 7); c.fill();
  const title = S.audio ? base(S.audio.name) : 'Sua música';
  const fs = Math.round(m * .062); c.font = `800 ${fs}px Archivo, system-ui, sans-serif`;
  c.fillStyle = '#f3f2ef'; c.textAlign = 'center'; c.textBaseline = 'top';
  const lines = [], words = title.split(/\s+/); let ln = '';
  for (const wd of words) { const t = ln ? ln + ' ' + wd : wd; if (c.measureText(t).width > W * .84 && ln) { lines.push(ln); ln = wd; } else ln = t; }
  if (ln) lines.push(ln);
  if (lines.length > 2) { lines.length = 2; lines[1] += '…'; }
  lines.forEach((l, i) => c.fillText(l, cx, cy + r + m * .07 + i * fs * 1.15, W * .9));
}
function changed() { draw(); hideResult(); }
function hideResult() { $('resB').hidden = true; $('go').classList.add('pri'); $('go').textContent = 'Gerar MP4'; }

async function setAudio(f) {
  S.audio = f; S.adur = null; hideResult(); $('errB').hidden = true;
  $('audioName').textContent = f.name; $('audioMeta').textContent = mb(f.size) + ' · lendo duração…';
  $('slotAudio').classList.add('has'); $('rmAudio').hidden = false; $('go').disabled = false;
  $('durB').textContent = 'Duração: …';
  if (S.fromMp3) clearCover();
  draw();
  S.adur = await probeDur(f); if (S.audio !== f) return;
  $('audioMeta').textContent = [mb(f.size), tm(S.adur)].filter(Boolean).join(' · ');
  $('durB').textContent = S.adur ? 'Duração do vídeo: ' + tm(S.adur) : 'Duração não lida — o vídeo terá a duração do áudio';
  if (!S.img) grabEmbeddedArt(f);
}
async function grabEmbeddedArt(f) {
  try {
    const data = await exclusive(() => {
      if (S.audio !== f || S.img) throw new Error('skip');
      return runFF({ inputs: [{ dir: '/art' + (++uid), file: f }], out: '/capa-mp3.jpg', argv: ['-hide_banner', '-i', `/art${uid}/${f.name}`, '-an', '-map', '0:v:0', '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', '2', '-y', '/capa-mp3.jpg'] });
    });
    if (S.audio !== f || S.img) return;
    await setCover(new File([data], 'capa do MP3.jpg', { type: 'image/jpeg' }), true);
  } catch {}
}
async function setCover(f, fromMp3 = false) {
  if (!/^image\//.test(f.type) && !/\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name)) return showErr('Esse arquivo não é uma imagem.');
  const url = URL.createObjectURL(f), img = new Image(); img.src = url;
  try { await img.decode(); } catch { URL.revokeObjectURL(url); return showErr('Não consegui abrir essa imagem. Tente JPG ou PNG.'); }
  if (S.imgURL) URL.revokeObjectURL(S.imgURL);
  Object.assign(S, { img, imgURL: url, fromMp3 });
  $('coverThumb').style.backgroundImage = `url("${url}")`;
  $('coverName').textContent = fromMp3 ? 'Capa do próprio MP3' : f.name;
  $('coverMeta').textContent = `${img.naturalWidth} × ${img.naturalHeight} px`;
  $('slotCover').classList.add('has'); $('rmCover').hidden = false; $('artNote').hidden = !fromMp3; $('errB').hidden = true;
  changed();
}
function clearCover() {
  if (S.imgURL) URL.revokeObjectURL(S.imgURL);
  Object.assign(S, { img: null, imgURL: null, fromMp3: false });
  $('coverThumb').style.backgroundImage = ''; $('coverName').textContent = 'Escolher imagem';
  $('coverMeta').textContent = 'JPG, PNG ou WEBP · aceita Ctrl+V';
  $('slotCover').classList.remove('has'); $('rmCover').hidden = true; $('artNote').hidden = true; changed();
}
function clearAudio() {
  S.audio = null; S.adur = null; $('audioName').textContent = 'Escolher o MP3'; $('audioMeta').textContent = 'ou arraste o arquivo aqui';
  $('slotAudio').classList.remove('has'); $('rmAudio').hidden = true; $('go').disabled = true; $('durB').textContent = 'Sem áudio escolhido';
  if (S.fromMp3) clearCover(); else changed();
}
function showErr(t) { $('errB').textContent = t; $('errB').hidden = false; }
function routeB(files) {
  for (const f of files) {
    if (/^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|avif)$/i.test(f.name)) setCover(f);
    else if (/^(audio|video)\//.test(f.type) || /\.(mp3|m4a|wav|ogg|flac|aac|mp4|mov|mkv|webm)$/i.test(f.name)) setAudio(f);
  }
}
$('inAudio').onchange = e => { if (e.target.files[0]) setAudio(e.target.files[0]); e.target.value = ''; };
$('inCover').onchange = e => { if (e.target.files[0]) setCover(e.target.files[0]); e.target.value = ''; };
$('rmAudio').onclick = clearAudio; $('rmCover').onclick = clearCover;
for (const id of ['slotAudio', 'slotCover']) {
  const el = $(id);
  el.addEventListener('dragover', e => { e.preventDefault(); el.classList.add('over'); });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); el.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) id === 'slotCover' ? setCover(f) : routeB([f]); });
}
$('pane-b').addEventListener('drop', e => { e.preventDefault(); routeB([...e.dataTransfer.files]); });
document.addEventListener('paste', e => {
  if ($('pane-b').hidden) return;
  const f = [...(e.clipboardData?.files || [])].find(x => /^image\//.test(x.type)); if (f) setCover(f);
});

function prog(p, txt) {
  $('progB').hidden = false; $('pbarB').style.width = Math.round(p * 100) + '%'; $('ptxtB').textContent = txt;
}
$('go').onclick = async () => {
  if (!S.audio || S.busy) return;
  S.busy = true; $('go').disabled = true; $('errB').hidden = true; hideResult(); prog(0, 'Aguardando o motor…');
  const f = S.audio, q = +fps(), ak = akbps(), t0 = performance.now();
  try {
    draw();
    const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', .95));
    const img = new Uint8Array(await blob.arrayBuffer()), dir = '/b' + (++uid);
    const data = await exclusive(() => {
      prog(0, 'Lendo o áudio…');
      return runFF({
        writes: [{ path: '/capa.jpg', data: img }], inputs: [{ dir, file: f }], out: '/saida.mp4', dur: S.adur,
        onp: p => prog(p, `Gerando vídeo… ${Math.round(p * 100)}% · ${tm((performance.now() - t0) / 1000)}`),
        measure: ['-hide_banner', '-i', `${dir}/${f.name}`, '-map', '0:a:0', '-f', 'null', '-'],
        argv: exact => ['-hide_banner', '-loop', '1', '-framerate', String(q), '-i', '/capa.jpg', '-i', `${dir}/${f.name}`,
          '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'libx264', '-preset', q > 1 ? 'ultrafast' : 'veryfast', '-tune', 'stillimage', '-crf', '20',
          '-pix_fmt', 'yuv420p', '-r', String(q), '-g', String(q * 10), '-c:a', 'aac', '-b:a', ak + 'k', ...(exact ? ['-t', exact.toFixed(3)] : []), '-shortest', '-movflags', '+faststart', '-y', '/saida.mp4']
      });
    });
    if (S.out) URL.revokeObjectURL(S.out);
    S.out = URL.createObjectURL(new Blob([data], { type: 'video/mp4' }));
    $('vidB').src = S.out; $('dlB').href = S.out; $('dlB').download = base(f.name) + '.mp4';
    $('resInfo').textContent = `${base(f.name)}.mp4 · ${mb(data.length)} · ${cv.width} × ${cv.height} · feito em ${tm((performance.now() - t0) / 1000)}`;
    $('resB').hidden = false; $('go').classList.remove('pri'); $('go').textContent = 'Gerar de novo';
  } catch (e) { if (!e.cancel) showErr(errText(e)); }
  finally { S.busy = false; $('progB').hidden = true; $('go').disabled = !S.audio; }
};
$('cancelB').onclick = () => E.kill();

draw();
if (document.fonts) document.fonts.load('800 40px Archivo').then(() => draw()).catch(() => {});
E.start();
}
