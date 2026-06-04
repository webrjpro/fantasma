// ════════════════════════════════════════════════
//  SPECTRA-7  —  EMF / Thermal / Audio Scanner
//  Ultra-realistic paranormal detection system
// ════════════════════════════════════════════════

(function () {
    'use strict';

    /* ── State ── */
    const S = {
        booted: false,
        on: false,          // scanning
        sbox: false,         // spirit box mode
        muted: false,
        sweep: 0,            // radar sweep angle
        heading: 0,          // compass heading (degrees)
        hasCompass: false,
        emf: 0.18,
        temp: 22.4,
        baseTemp: 22.4,
        dbLevel: -60,
        // Detection phases
        phase: 0,            // 0=idle, 1=pre-build, 2=rising, 3=peak, 4=decay
        phaseTimer: 0,
        nextEvent: 0,
        // Active anomaly
        anomaly: null,
        blips: [],
        // Audio
        ctx: null,
        clickTimer: null,
        ambientNode: null,
        sboxNode: null,
        logN: 0,
    };

    /* ── DOM ── */
    const $ = s => document.querySelector(s);
    const D = {
        boot: $('#boot'), bootFill: $('#boot-fill'), bootMsg: $('#boot-msg'),
        app: $('#app'),
        clock: $('#clock'), status: $('#hdr-status'), led: $('#led'),
        radar: $('#radar'), wave: $('#wave'),
        compass: $('#compass-labels'), heading: $('#heading'),
        emfBars: [1,2,3,4,5].map(i => $(`#eb${i}`)),
        emfRead: $('#emf-read'), clickRate: $('#click-rate'),
        tempNum: $('#temp-num'), tempStatus: $('#temp-status'), tempDelta: $('#temp-delta'),
        audioMode: $('#audio-mode'), dbLevel: $('#db-level'),
        instEmf: $('#inst-emf'), instTemp: $('#inst-temp'), instAudio: $('#inst-audio'),
        logBody: $('#log-body'), logN: $('#log-n'),
        btnStart: $('#btn-start'), btnText: $('#btn-text'), btnSvg: $('#btn-svg'),
        btnSbox: $('#btn-sbox'), btnMute: $('#btn-mute'), muteSvg: $('#mute-svg'),
    };

    /* ── Canvas ── */
    let rc, ac, rs, aw, ah;
    function setupCanvas() {
        const p = devicePixelRatio || 1;
        const rr = D.radar.getBoundingClientRect();
        rs = Math.floor(Math.min(rr.width, rr.height));
        D.radar.width = rs * p; D.radar.height = rs * p;
        D.radar.style.width = rs + 'px'; D.radar.style.height = rs + 'px';
        rc = D.radar.getContext('2d'); rc.scale(p, p);

        const ar = D.wave.getBoundingClientRect();
        aw = Math.floor(ar.width); ah = Math.floor(ar.height);
        D.wave.width = aw * p; D.wave.height = ah * p;
        D.wave.style.width = aw + 'px'; D.wave.style.height = ah + 'px';
        ac = D.wave.getContext('2d'); ac.scale(p, p);
    }

    /* ════════════════════════
       AUDIO ENGINE
    ════════════════════════ */
    function initAudio() {
        if (S.ctx) return;
        try { S.ctx = new (window.AudioContext || window.webkitAudioContext)(); }
        catch(e) {}
    }

    // Simple tone
    function tone(freq, dur, vol, type) {
        if (S.muted || !S.ctx) return;
        try {
            const c = S.ctx, o = c.createOscillator(), g = c.createGain();
            o.type = type || 'sine';
            o.frequency.setValueAtTime(freq, c.currentTime);
            g.gain.setValueAtTime(0, c.currentTime);
            g.gain.linearRampToValueAtTime(vol || .1, c.currentTime + .005);
            g.gain.exponentialRampToValueAtTime(.0001, c.currentTime + (dur || .06));
            o.connect(g); g.connect(c.destination);
            o.start(c.currentTime); o.stop(c.currentTime + (dur || .06));
        } catch(e) {}
    }

    // Geiger-style EMF click
    function emfClick() {
        if (S.muted || !S.ctx) return;
        try {
            const c = S.ctx, b = c.createBuffer(1, c.sampleRate * .008, c.sampleRate);
            const d = b.getChannelData(0);
            for (let i = 0; i < d.length; i++) d[i] = (Math.random()*2-1) * Math.exp(-i/d.length*8);
            const s = c.createBufferSource(); s.buffer = b;
            const g = c.createGain(); g.gain.value = .35;
            const f = c.createBiquadFilter(); f.type='highpass'; f.frequency.value=2000;
            s.connect(f); f.connect(g); g.connect(c.destination); s.start();
        } catch(e) {}
    }

    // Ambient hiss (continuous when scanning)
    function startAmbient() {
        if (!S.ctx || S.ambientNode) return;
        try {
            const c = S.ctx, len = c.sampleRate * 2;
            const buf = c.createBuffer(1, len, c.sampleRate);
            const d = buf.getChannelData(0);
            for (let i = 0; i < len; i++) d[i] = (Math.random()*2-1) * .03;
            const s = c.createBufferSource(); s.buffer = buf; s.loop = true;
            const g = c.createGain(); g.gain.value = S.muted ? 0 : .08;
            const f = c.createBiquadFilter(); f.type='bandpass'; f.frequency.value=3000; f.Q.value=.5;
            s.connect(f); f.connect(g); g.connect(c.destination); s.start();
            S.ambientNode = { source: s, gain: g };
        } catch(e) {}
    }
    function stopAmbient() {
        if (S.ambientNode) {
            try { S.ambientNode.source.stop(); } catch(e) {}
            S.ambientNode = null;
        }
    }

    // Spirit Box — radio frequency sweep
    function startSpiritBox() {
        if (!S.ctx || S.sboxNode) return;
        try {
            const c = S.ctx;
            // White noise source
            const len = c.sampleRate * 3;
            const buf = c.createBuffer(1, len, c.sampleRate);
            const d = buf.getChannelData(0);
            for (let i = 0; i < len; i++) d[i] = (Math.random()*2-1);
            const noise = c.createBufferSource(); noise.buffer = buf; noise.loop = true;
            // Sweeping bandpass filter
            const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 8;
            // LFO to sweep the filter
            const lfo = c.createOscillator(); lfo.type = 'sawtooth'; lfo.frequency.value = 3.5;
            const lfoGain = c.createGain(); lfoGain.gain.value = 4000;
            const lfoOffset = c.createConstantSource(); lfoOffset.offset.value = 5000;
            lfo.connect(lfoGain); lfoGain.connect(bp.frequency);
            lfoOffset.connect(bp.frequency);
            // Output gain
            const g = c.createGain(); g.gain.value = S.muted ? 0 : .12;
            noise.connect(bp); bp.connect(g); g.connect(c.destination);
            noise.start(); lfo.start(); lfoOffset.start();
            S.sboxNode = { noise, lfo, lfoOffset, gain: g, filter: bp };
        } catch(e) {}
    }
    function stopSpiritBox() {
        if (S.sboxNode) {
            try {
                S.sboxNode.noise.stop();
                S.sboxNode.lfo.stop();
                S.sboxNode.lfoOffset.stop();
            } catch(e) {}
            S.sboxNode = null;
        }
    }

    // EMF click scheduler — rate proportional to EMF level
    function updateClickRate() {
        if (S.clickTimer) clearInterval(S.clickTimer);
        if (!S.on) return;
        // Clicks per second: 0.5 at baseline, up to 30 at max EMF
        const cps = .5 + Math.pow(Math.max(0, S.emf - .2) / 4.8, 1.5) * 29;
        const interval = Math.max(30, 1000 / cps);
        D.clickRate.textContent = Math.round(cps) + ' c/s';
        S.clickTimer = setInterval(() => {
            if (S.on && !S.muted) emfClick();
        }, interval);
    }

    // Static burst
    function staticBurst(dur) {
        if (S.muted || !S.ctx) return;
        try {
            const c = S.ctx, len = c.sampleRate*(dur||.4);
            const buf = c.createBuffer(1, len, c.sampleRate);
            const d = buf.getChannelData(0);
            for (let i=0;i<len;i++) d[i]=(Math.random()*2-1)*.2;
            const s = c.createBufferSource(); s.buffer=buf;
            const g = c.createGain();
            g.gain.setValueAtTime(.2,c.currentTime);
            g.gain.exponentialRampToValueAtTime(.001,c.currentTime+(dur||.4));
            s.connect(g); g.connect(c.destination); s.start();
        } catch(e){}
    }

    /* ════════════════════════
       COMPASS (Device Orientation)
    ════════════════════════ */
    function initCompass() {
        // iOS 13+ requires permission
        if (typeof DeviceOrientationEvent !== 'undefined' &&
            typeof DeviceOrientationEvent.requestPermission === 'function') {
            DeviceOrientationEvent.requestPermission().then(r => {
                if (r === 'granted') bindCompass();
            }).catch(() => {});
        } else {
            bindCompass();
        }
    }

    function bindCompass() {
        window.addEventListener('deviceorientation', e => {
            let h = null;
            if (e.webkitCompassHeading !== undefined) {
                h = e.webkitCompassHeading; // iOS
            } else if (e.alpha !== null) {
                h = (360 - e.alpha) % 360; // Android
            }
            if (h !== null) {
                S.heading = h;
                S.hasCompass = true;
            }
        }, true);

        window.addEventListener('deviceorientationabsolute', e => {
            if (e.alpha !== null) {
                S.heading = (360 - e.alpha) % 360;
                S.hasCompass = true;
            }
        }, true);
    }

    /* ════════════════════════
       BOOT
    ════════════════════════ */
    function boot() {
        const msgs = [
            'Inicializando hardware...',
            'Calibrando sensor EMF...',
            'Verificando sensor térmico...',
            'Inicializando captura de áudio...',
            'Carregando banco de frequências...',
            'Testando antena de varredura...',
            'Self-test... OK',
            'Pronto.',
        ];
        let i = 0;
        const iv = setInterval(() => {
            if (i < msgs.length) {
                D.bootMsg.textContent = msgs[i];
                D.bootFill.style.width = ((i+1)/msgs.length*100)+'%';
                i++;
            } else {
                clearInterval(iv);
                setTimeout(() => {
                    D.boot.classList.add('hidden');
                    D.app.classList.remove('hidden');
                    S.booted = true;
                    setupCanvas();
                    go();
                }, 350);
            }
        }, 350);
    }

    function go() {
        log('SPECTRA-7 v3.2.1 — sistema inicializado');
        log('EMF baseline: 0.18 mG | Temp: ' + S.temp.toFixed(1) + '°C');
        updateClock();
        setInterval(updateClock, 1000);
        requestAnimationFrame(loop);
    }

    /* ════════════════════════
       MAIN LOOP
    ════════════════════════ */
    let lt = 0;
    function loop(ts) {
        const dt = Math.min((ts-lt)/1000, .1); lt = ts;

        if (S.on) {
            S.sweep = (S.sweep + dt * 1.6) % (Math.PI*2);

            // Detection state machine
            if (S.phase === 0 && Date.now() >= S.nextEvent) {
                beginPhase1();
            }
            updatePhases(dt);
        }

        updateSensors(dt);
        drawRadar();
        drawWave(ts);
        updateCompassUI();

        requestAnimationFrame(loop);
    }

    /* ════════════════════════
       DETECTION STATE MACHINE
       Phase 0: idle (normal baseline)
       Phase 1: pre-build (30-90s of very subtle EMF micro-rises, user barely notices)
       Phase 2: rising (EMF climbing, temp starting to drop, clicks accelerating)
       Phase 3: peak (full anomaly — blip on radar, EMF 4-5, temp drops hard, static)
       Phase 4: decay (slowly returning to normal)
    ════════════════════════ */

    function scheduleNext() {
        S.nextEvent = Date.now() + 15000 + Math.random() * 30000;
    }

    function beginPhase1() {
        S.phase = 1;
        S.phaseTimer = 0;
        // Duration 6-15 seconds of subtle hints
        S._p1dur = 6 + Math.random() * 9;
        log('Leve variação no campo eletromagnético');
    }

    function updatePhases(dt) {
        S.phaseTimer += dt;

        if (S.phase === 1) {
            // After duration, escalate
            if (S.phaseTimer >= S._p1dur) {
                S.phase = 2; S.phaseTimer = 0;
                S._p2dur = 4 + Math.random() * 6;
                log('EMF em elevação — monitorando', 'w');
            }
        }
        else if (S.phase === 2) {
            if (S.phaseTimer >= S._p2dur) {
                S.phase = 3; S.phaseTimer = 0;
                S._p3dur = 4 + Math.random() * 8;
                triggerAnomaly();
            }
        }
        else if (S.phase === 3) {
            // Update anomaly blip movement
            if (S.anomaly) {
                S.anomaly.x += S.anomaly.dx + (Math.random()-.5)*.02;
                S.anomaly.y += S.anomaly.dy + (Math.random()-.5)*.02;
            }
            if (S.phaseTimer >= S._p3dur) {
                S.phase = 4; S.phaseTimer = 0;
                S._p4dur = 5 + Math.random() * 5;
                endAnomaly();
            }
        }
        else if (S.phase === 4) {
            if (S.phaseTimer >= S._p4dur) {
                S.phase = 0; S.phaseTimer = 0;
                S.anomaly = null;
                D.instEmf.classList.remove('active');
                D.instTemp.classList.remove('active');
                D.instAudio.classList.remove('active');
                D.status.textContent = 'SCANNING';
                D.status.className = 'hdr-status on';
                D.led.className = 'led on';
                log('Leituras normalizadas');
                scheduleNext();
            }
        }
    }

    function triggerAnomaly() {
        const dist = 1.2 + Math.random() * 9;
        const angle = Math.random() * Math.PI * 2;
        const intensity = .4 + Math.random() * .6;
        const freq = 14 + Math.random() * 48;

        S.anomaly = {
            x: Math.cos(angle) * dist,
            y: Math.sin(angle) * dist,
            dist, intensity, freq,
            dx: (Math.random()-.5)*.025,
            dy: (Math.random()-.5)*.025,
            phase: Math.random() * Math.PI * 2,
        };

        // Subtle screen flicker
        document.body.classList.add('glitch');
        setTimeout(() => document.body.classList.remove('glitch'), 200);

        // Static burst
        staticBurst(.6);

        // Vibrate
        if (navigator.vibrate) navigator.vibrate([30,20,50,20,30]);

        // Panel highlights
        D.instEmf.classList.add('active');
        D.instTemp.classList.add('active');
        D.instAudio.classList.add('active');

        // Status LED blinks red
        D.led.className = 'led hot';

        // Occasional extra glitches during peak
        const gn = 1 + Math.floor(Math.random()*2);
        for (let i = 0; i < gn; i++) {
            setTimeout(() => {
                if (S.phase !== 3) return;
                document.body.classList.add('glitch');
                setTimeout(() => document.body.classList.remove('glitch'), 180);
                staticBurst(.2);
                if (navigator.vibrate) navigator.vibrate([20,15,30]);
            }, 1500 + Math.random() * (S._p3dur * 800));
        }

        log('Pico EMF: ' + (S.emf*2.5).toFixed(1) + ' mG — anomalia a ' + dist.toFixed(1) + 'm', 'd');
    }

    function endAnomaly() {
        log('Sinal enfraquecendo — retornando ao baseline');
        D.led.className = 'led on';
    }

    /* ════════════════════════
       SENSOR UPDATES
    ════════════════════════ */
    function updateSensors(dt) {
        // ── EMF ──
        let emfTarget;
        const noise = (Math.random()-.5) * .06; // natural micro-noise
        if (S.phase === 0) emfTarget = .18 + noise;
        else if (S.phase === 1) emfTarget = .25 + Math.sin(S.phaseTimer*1.2)*.15 + noise;
        else if (S.phase === 2) emfTarget = .6 + (S.phaseTimer/S._p2dur)*2.5 + noise;
        else if (S.phase === 3) emfTarget = S.anomaly ? 1.5 + S.anomaly.intensity*3.5 + (Math.random()-.5)*.5 : 3;
        else if (S.phase === 4) {
            const fade = 1 - S.phaseTimer/S._p4dur;
            emfTarget = .18 + fade*2.5 + noise;
        }
        else emfTarget = .18 + noise;

        if (!S.on) emfTarget = .12;
        S.emf += (emfTarget - S.emf) * dt * 3;
        S.emf = Math.max(0, S.emf);

        const lvl = Math.round(Math.max(0, Math.min(5, S.emf)));
        const cls = ['a1','a2','a3','a4','a5'];
        D.emfBars.forEach((b,i) => { b.className = 'eb'; if(i<lvl) b.classList.add(cls[i]); });
        const mg = (S.emf*2.5).toFixed(1);
        D.emfRead.textContent = mg + ' mG';
        D.emfRead.classList.remove('warn','danger');
        if (lvl>=5) D.emfRead.classList.add('danger');
        else if (lvl>=3) D.emfRead.classList.add('warn');

        // Update click rate
        if (S.on) updateClickRate();

        // ── Temperature ──
        let tempTarget;
        if (S.phase === 0) tempTarget = S.baseTemp + (Math.random()-.5)*.08;
        else if (S.phase === 1) tempTarget = S.baseTemp - .3 - Math.random()*.4;
        else if (S.phase === 2) tempTarget = S.baseTemp - 2 - (S.phaseTimer/S._p2dur)*6;
        else if (S.phase === 3) tempTarget = S.anomaly ? S.baseTemp - S.anomaly.intensity*16 - 3 : S.baseTemp-10;
        else if (S.phase === 4) {
            const fade = 1 - S.phaseTimer/S._p4dur;
            tempTarget = S.baseTemp - fade*8;
        }
        else tempTarget = S.baseTemp;

        if (!S.on) tempTarget = S.baseTemp;
        const tSpeed = S.phase >= 2 ? 1 : (S.phase === 1 ? .4 : .2);
        S.temp += (tempTarget - S.temp) * dt * tSpeed;

        D.tempNum.textContent = S.temp.toFixed(1);
        const diff = S.baseTemp - S.temp;
        D.tempNum.classList.remove('cold','ice');
        D.tempStatus.classList.remove('drop','ice');
        D.tempDelta.classList.remove('neg','crit');

        const delta = -diff;
        D.tempDelta.textContent = 'Δ ' + (delta >= 0 ? '+' : '') + delta.toFixed(1);

        if (diff > 8) {
            D.tempNum.classList.add('ice');
            D.tempStatus.textContent = 'QUEDA CRÍTICA'; D.tempStatus.classList.add('ice');
            D.tempDelta.classList.add('crit');
        } else if (diff > 3) {
            D.tempNum.classList.add('cold');
            D.tempStatus.textContent = 'QUEDA'; D.tempStatus.classList.add('drop');
            D.tempDelta.classList.add('neg');
        } else if (diff > .6) {
            D.tempStatus.textContent = 'VARIAÇÃO'; D.tempStatus.classList.add('drop');
            D.tempDelta.classList.add('neg');
        } else {
            D.tempStatus.textContent = 'ESTÁVEL';
        }

        // ── dB Level ──
        let dbTarget;
        if (S.phase >= 3) dbTarget = -20 + S.anomaly?.intensity*15 || -15;
        else if (S.phase === 2) dbTarget = -35;
        else if (S.phase === 1) dbTarget = -48;
        else dbTarget = S.on ? -55 : -65;
        if (S.sbox) dbTarget += 12;

        S.dbLevel += (dbTarget - S.dbLevel) * dt * 2;
        D.dbLevel.textContent = Math.round(S.dbLevel) + ' dB';
        D.dbLevel.classList.remove('neg','crit');
        if (S.dbLevel > -25) D.dbLevel.classList.add('crit');
        else if (S.dbLevel > -40) D.dbLevel.classList.add('neg');

        // Audio mode label
        if (S.sbox) {
            D.audioMode.textContent = 'SPIRIT BOX';
            D.audioMode.classList.add('warn');
        } else if (S.on) {
            D.audioMode.textContent = S.phase >= 3 ? 'ATIVO' : 'MONITOR';
            D.audioMode.classList.remove('warn');
            if (S.phase >= 3) D.audioMode.classList.add('danger');
            else D.audioMode.classList.remove('danger');
        } else {
            D.audioMode.textContent = '--';
            D.audioMode.classList.remove('warn','danger');
        }
    }

    /* ════════════════════════
       COMPASS UI
    ════════════════════════ */
    function updateCompassUI() {
        if (S.hasCompass) {
            D.compass.style.transform = `rotate(${-S.heading}deg)`;
            D.heading.textContent = Math.round(S.heading) + '°';
        } else {
            D.heading.textContent = '---°';
        }
    }

    /* ════════════════════════
       RADAR DRAWING
    ════════════════════════ */
    function drawRadar() {
        const c = rc, s = rs, cx = s/2, cy = s/2, r = s/2-2;
        c.clearRect(0,0,s,s);

        // Background
        const bg = c.createRadialGradient(cx,cy,0,cx,cy,r);
        bg.addColorStop(0,'#081508');bg.addColorStop(.7,'#050f08');bg.addColorStop(1,'#030906');
        c.beginPath(); c.arc(cx,cy,r,0,Math.PI*2); c.fillStyle=bg; c.fill();

        const isHot = S.phase >= 3;
        const gc = isHot ? [255,32,48] : [0,255,136];

        // Grid rings
        for(let i=1;i<=4;i++){
            c.beginPath(); c.arc(cx,cy,r*i/4,0,Math.PI*2);
            c.strokeStyle=`rgba(${gc},.${5+i})`; c.lineWidth=.5; c.stroke();
        }
        // Cross
        c.beginPath(); c.moveTo(cx,cy-r); c.lineTo(cx,cy+r);
        c.moveTo(cx-r,cy); c.lineTo(cx+r,cy);
        c.strokeStyle=`rgba(${gc},.06)`; c.lineWidth=.5; c.stroke();

        if (S.on) {
            // Sweep trail
            for(let i=0;i<20;i++){
                const a=S.sweep-(.5*i/20), al=(1-i/20)*.1;
                c.beginPath(); c.moveTo(cx,cy);
                c.arc(cx,cy,r,a,a+.025); c.closePath();
                c.fillStyle=`rgba(${gc},${al})`; c.fill();
            }
            // Sweep line
            const sx=cx+Math.cos(S.sweep)*r, sy=cy+Math.sin(S.sweep)*r;
            c.beginPath(); c.moveTo(cx,cy); c.lineTo(sx,sy);
            const sc=isHot?'#ee2030':'#00ff88';
            c.strokeStyle=sc; c.lineWidth=1.2;
            c.shadowColor=sc; c.shadowBlur=6; c.stroke(); c.shadowBlur=0;
        }

        // Center dot
        c.beginPath(); c.arc(cx,cy,2,0,Math.PI*2);
        const cd=isHot?'#ee2030':'#00ff88';
        c.fillStyle=cd; c.shadowColor=cd; c.shadowBlur=4; c.fill(); c.shadowBlur=0;

        // Anomaly blip
        if (S.anomaly && S.phase >= 3) {
            const bx=cx+(S.anomaly.x/12)*r, by=cy+(S.anomaly.y/12)*r;
            const p=(Date.now()/250+S.anomaly.phase)%(Math.PI*2);
            const pulse=.5+Math.sin(p)*.5;
            const sz=2+S.anomaly.intensity*3;
            // Rings
            c.beginPath(); c.arc(bx,by,sz*3*pulse,0,Math.PI*2);
            c.fillStyle='rgba(238,32,48,.06)'; c.fill();
            c.beginPath(); c.arc(bx,by,sz*1.8*pulse,0,Math.PI*2);
            c.fillStyle='rgba(238,32,48,.14)'; c.fill();
            // Core
            c.beginPath(); c.arc(bx,by,sz*pulse,0,Math.PI*2);
            c.fillStyle='#ee2030'; c.shadowColor='#ee2030'; c.shadowBlur=10;
            c.fill(); c.shadowBlur=0;
        }
        // Decay: fading blip
        else if (S.anomaly && S.phase === 4) {
            const fade = Math.max(0, 1 - S.phaseTimer/S._p4dur);
            if (fade > .05) {
                const bx=cx+(S.anomaly.x/12)*r, by=cy+(S.anomaly.y/12)*r;
                const sz = 2 * fade;
                c.beginPath(); c.arc(bx,by,sz,0,Math.PI*2);
                c.fillStyle=`rgba(238,32,48,${fade*.4})`; c.fill();
            }
        }

        // Outer ring
        c.beginPath(); c.arc(cx,cy,r,0,Math.PI*2);
        c.strokeStyle=`rgba(${gc},.2)`; c.lineWidth=1.2; c.stroke();

        // Tick marks
        for(let deg=0;deg<360;deg+=10){
            const a=deg*Math.PI/180;
            const main=deg%90===0, mid=deg%30===0;
            const len=main?6:(mid?3.5:2);
            c.beginPath();
            c.moveTo(cx+Math.cos(a)*(r-len),cy+Math.sin(a)*(r-len));
            c.lineTo(cx+Math.cos(a)*r,cy+Math.sin(a)*r);
            c.strokeStyle=`rgba(${gc},${main?.35:(mid?.15:.08)})`;
            c.lineWidth=main?1:.5; c.stroke();
        }
    }

    /* ── Audio Waveform ── */
    function drawWave(ts) {
        const c=ac,w=aw,h=ah;
        c.clearRect(0,0,w,h);
        c.fillStyle='#060808'; c.fillRect(0,0,w,h);
        const mid=h/2, t=ts/1000;
        c.beginPath(); c.moveTo(0,mid);
        for(let x=0;x<w;x++){
            let a;
            if(S.phase>=3){
                a=Math.sin(x*.13+t*6.5)*(h*.3)+Math.sin(x*.06+t*4)*(h*.1)+(Math.random()-.5)*h*.18;
            } else if(S.phase===2){
                a=Math.sin(x*.08+t*3)*(h*.12)+(Math.random()-.5)*h*.06;
            } else if(S.phase===1){
                a=Math.sin(x*.06+t*2.2)*(h*.06)+(Math.random()-.5)*h*.03;
            } else if(S.sbox){
                a=Math.sin(x*.2+t*12)*(h*.15)+(Math.random()-.5)*h*.25;
            } else if(S.on){
                a=Math.sin(x*.035+t*1.5)*(h*.03)+(Math.random()-.5)*h*.015;
            } else {
                a=(Math.random()-.5)*h*.008;
            }
            c.lineTo(x,mid+a);
        }
        const col=S.phase>=3?'#ee2030':(S.phase>=1?'#dd8800':'#00ff88');
        c.strokeStyle=S.sbox?'#dd8800':col; c.lineWidth=1;
        c.shadowColor=c.strokeStyle; c.shadowBlur=S.phase>=3?4:2;
        c.stroke(); c.shadowBlur=0;
    }

    /* ════════════════════════
       CONTROLS
    ════════════════════════ */
    function toggleScan() {
        initAudio();
        S.on = !S.on;
        D.btnStart.classList.toggle('on', S.on);
        if (S.on) {
            D.btnSvg.innerHTML = '<rect x="6" y="5" width="4" height="14"/><rect x="14" y="5" width="4" height="14"/>';
            D.btnText.textContent = 'ATIVO';
            D.status.textContent = 'SCANNING'; D.status.className = 'hdr-status on';
            D.led.className = 'led on';
            D.audioMode.textContent = 'MONITOR';
            startAmbient();
            log('Varredura iniciada');
            scheduleNext();
            // Request compass on first scan
            initCompass();
        } else {
            D.btnSvg.innerHTML = '<polygon points="7,4 19,12 7,20"/>';
            D.btnText.textContent = 'INICIAR';
            D.status.textContent = 'STANDBY'; D.status.className = 'hdr-status';
            D.led.className = 'led';
            D.audioMode.textContent = '--';
            D.clickRate.textContent = '0 c/s';
            stopAmbient();
            if (S.clickTimer) clearInterval(S.clickTimer);
            // Reset detection
            S.phase=0; S.phaseTimer=0; S.anomaly=null;
            clearTimeout(S.prePhaseTimeout);
            D.instEmf.classList.remove('active');
            D.instTemp.classList.remove('active');
            D.instAudio.classList.remove('active');
            if (S.sbox) { S.sbox=false; stopSpiritBox(); D.btnSbox.classList.remove('sbox-on'); }
            log('Varredura encerrada');
        }
    }

    function toggleSBox() {
        if (!S.on) return;
        initAudio();
        S.sbox = !S.sbox;
        D.btnSbox.classList.toggle('sbox-on', S.sbox);
        if (S.sbox) { startSpiritBox(); log('Spirit Box ativado — varrendo frequências'); }
        else { stopSpiritBox(); log('Spirit Box desativado'); }
    }

    function toggleMute() {
        S.muted = !S.muted;
        D.btnMute.classList.toggle('on', !S.muted);
        if (S.muted) {
            D.muteSvg.innerHTML='<path d="M3 9v6h4l5 5V4L7 9H3z"/><line x1="18" y1="9" x2="24" y2="15" stroke="currentColor" stroke-width="2"/><line x1="24" y1="9" x2="18" y2="15" stroke="currentColor" stroke-width="2"/>';
            if (S.ambientNode) S.ambientNode.gain.gain.value=0;
            if (S.sboxNode) S.sboxNode.gain.gain.value=0;
        } else {
            D.muteSvg.innerHTML='<path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0014 8.5v7a4.49 4.49 0 002.5-3.5zM14 3.23v2.06a6.51 6.51 0 010 13.42v2.06A8.51 8.51 0 0014 3.23z"/>';
            if (S.ambientNode) S.ambientNode.gain.gain.value=.08;
            if (S.sboxNode) S.sboxNode.gain.gain.value=.12;
        }
    }

    /* ── Utility ── */
    function updateClock() {
        D.clock.textContent = new Date().toLocaleTimeString('pt-BR',{hour12:false});
    }

    function log(msg, type) {
        S.logN++;
        D.logN.textContent = S.logN;
        const t = new Date().toLocaleTimeString('pt-BR',{hour12:false});
        const el = document.createElement('div');
        el.className = 'le';
        const tc = type==='d'?'d':(type==='w'?'w':'');
        el.innerHTML = `<span class="le-t">${t}</span><span class="le-m ${tc}">${msg}</span>`;
        D.logBody.insertBefore(el, D.logBody.firstChild);
        while(D.logBody.children.length > 35) D.logBody.removeChild(D.logBody.lastChild);
    }

    /* ── Bind Events ── */
    D.btnStart.addEventListener('click', toggleScan);
    D.btnSbox.addEventListener('click', toggleSBox);
    D.btnMute.addEventListener('click', toggleMute);
    D.btnMute.classList.add('on');

    ['click','touchstart'].forEach(e => document.addEventListener(e, ()=>initAudio(), {once:true}));

    let rzt;
    window.addEventListener('resize', () => { clearTimeout(rzt); rzt=setTimeout(()=>{if(S.booted)setupCanvas();},200); });
    window.addEventListener('orientationchange', () => setTimeout(()=>{if(S.booted)setupCanvas();},400));
    document.addEventListener('touchmove', e=>{if(!e.target.closest('.log-body'))e.preventDefault();},{passive:false});

    /* ── GO ── */
    boot();
})();
