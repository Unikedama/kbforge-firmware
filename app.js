// SPDX-License-Identifier: GPL-2.0-or-later
// kbforge-firmware (kbfw-web) — Copyright (C) 2026 the kbforge-firmware authors
// kbfw-web — キーボード・ファームウェア作成機（ブラウザ完結）
// kbforge/core の firmware.py / kle.py / mcu.py を JS へ忠実移植。
// 実行時にサーバもLLMも使わない、純・決定論的ジェネレータ。
'use strict';

// ============================================================
// 1. KLE パース（kle.py: parse_kle 移植）
//    返り値: [{label, x, y, w, h}]  x,y はキー中心の 1u 座標（y下向き）
// ============================================================
function parseKLE(raw) {
  let txt = raw.trim();
  if (!txt.startsWith('[')) throw new Error('KLE RAW が配列 [ で始まっていません');
  let rows;
  try {
    rows = JSON.parse(txt);
  } catch (e) {
    rows = JSON.parse('[' + txt + ']');   // 外側 [] 無しの Raw data 貼り付け
  }
  if (!Array.isArray(rows)) throw new Error('KLE RAW の形式が不正です');
  // 単一行（配列を1つも含まない）なら1行として包む
  if (rows.length && !rows.some(Array.isArray)) rows = [rows];
  // 先頭のメタデータ object（{"name":...} など）や非配列要素は下の loop で skip される
  const keys = [];
  let y = 0.0;
  const warns = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    let x = 0.0, w = 1.0, h = 1.0;
    for (const item of row) {
      if (item && typeof item === 'object') {
        x += item.x || 0.0;
        y += item.y || 0.0;
        if ('w' in item) w = item.w;
        if ('h' in item) h = item.h;
        if ('r' in item || 'rx' in item || 'ry' in item) {
          if (!warns.includes('rot')) warns.push('rot');
        }
      } else {
        const label = String(item).replace(/\\n/g, ' ').replace(/\n/g, ' ')
          .replace(/<br>/g, ' ').trim();
        keys.push({
          label: label || '(blank)',
          x: round(x + w / 2, 4),
          y: round(y + h / 2, 4),
          w, h,
        });
        x += w;
        w = 1.0; h = 1.0;
      }
    }
    y += 1.0;
  }
  if (warns.includes('rot')) {
    console.warn('KLE回転(r/rx/ry)は未対応。無視しました');
  }
  return { keys, rotWarn: warns.includes('rot') };
}

function round(v, n) { const p = Math.pow(10, n); return Math.round(v * p) / p; }

// 1次元の値を tol 以内でまとめ、各値→クラスタindex を返す（kle.py: _cluster）
function cluster(vals, tol) {
  const order = [...vals.keys()].sort((a, b) => vals[a] - vals[b]);
  const reps = new Array(vals.length).fill(null);
  const centers = []; // [mean, count]
  for (const i of order) {
    const v = vals[i];
    if (centers.length && v - centers[centers.length - 1][0] <= tol) {
      const c = centers[centers.length - 1];
      centers[centers.length - 1] = [(c[0] * c[1] + v) / (c[1] + 1), c[1] + 1];
      reps[i] = centers.length - 1;
    } else {
      centers.push([v, 1]);
      reps[i] = centers.length - 1;
    }
  }
  return { reps, centers: centers.map(c => c[0]) };
}

// ============================================================
// 2. KLE → items（電気マトリクス割当）
//    非分割: row=y-cluster, col=x-cluster
//    分割:   最大xギャップで左右分割。左手 row=r / 右手 row=r+R（QMK split規約）
//            col は手ごと左→右で 0..C-1。matrix_pins は片手ぶん（cols=C, rows=R）
// ============================================================
function buildItems(keys, split) {
  // 電気 row は全体の y クラスタで統一（左右で行を揃える）
  const rowOf = cluster(keys.map(k => k.y), 0.5).reps;
  keys.forEach((k, i) => { k.row = rowOf[i]; });
  const R = 1 + Math.max(...keys.map(k => k.row));

  let hands;
  let splitInfo = null;
  if (split) {
    const xs = [...keys.map(k => k.x)].sort((a, b) => a - b);
    let best = { gap: -1, mid: 0 };
    for (let i = 0; i < xs.length - 1; i++) {
      const g = xs[i + 1] - xs[i];
      if (g > best.gap) best = { gap: g, mid: (xs[i + 1] + xs[i]) / 2 };
    }
    const left = keys.filter(k => k.x < best.mid);
    const right = keys.filter(k => k.x >= best.mid);
    hands = [{ name: 'left', keys: left, rowOffset: R },
             { name: 'right', keys: right, rowOffset: 0 }];
    splitInfo = { mid: best.mid, gap: best.gap, left: left.length, right: right.length };
  } else {
    hands = [{ name: '', keys, rowOffset: 0 }];
  }

  let C = 0;
  for (const hand of hands) {
    const colOf = cluster(hand.keys.map(k => k.x), 0.5).reps;
    hand.keys.forEach((k, i) => { k.col = colOf[i]; });
    C = Math.max(C, 1 + Math.max(...hand.keys.map(k => k.col)));
  }

  // 全キー統一キャンバス（keyboard.json LAYOUT 用 kx,ky[u]）
  const minX = Math.min(...keys.map(k => k.x));
  const minY = Math.min(...keys.map(k => k.y));
  const items = [];
  for (const hand of hands) {
    for (const k of hand.keys) {
      items.push({
        row: k.row + hand.rowOffset,   // matrix row（右手 or 非分割=row, 左手=row+R）
        col: k.col,
        physRow: k.row,                // ピン割当は片手ぶんの物理 row
        hand: hand.name,
        kx: round(k.x - minX, 3),
        ky: round(k.y - minY, 3),
        kw: round(k.w, 3),
        label: k.label,
      });
    }
  }
  // 物理読み順: y（上→下）→ x（左→右）
  items.sort((a, b) => (round(a.ky, 1) - round(b.ky, 1)) || (a.kx - b.kx));
  return { items, R, C, split, splitInfo };
}

// ============================================================
// 3. MCU プロファイル（mcu.py の pool + firmware.py のピン変換）
// ============================================================
const PROMICRO_QMK = {
  D0: 'D2', D1: 'D3', D2: 'D1', D3: 'D0', D4: 'D4', D5: 'C6', D6: 'D7', D7: 'E6',
  D8: 'B4', D9: 'B5', D10: 'B6', D16: 'B2', D14: 'B3', D15: 'B1',
  A0: 'F7', A1: 'F6', A2: 'F5', A3: 'F4',
};
function rpPin(gid) { const n = gid.startsWith('GPIO') ? gid.slice(4) : gid; return 'GP' + n; }
function pmPin(gid) { return PROMICRO_QMK[gid]; }

const MCU = {
  rp2040_zero: {
    processor: 'RP2040', bootloader: 'rp2040', flavor: 'vial',
    pool: () => [...range(0, 16), 26, 27, 28, 29].map(String),
    pinf: rpPin, label: 'RP2040-Zero', artifact: '.uf2', tree: 'vial-qmk',
  },
  promicro: {
    processor: 'atmega32u4', bootloader: 'caterina', flavor: 'via',
    pool: () => ['D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9',
                 'D10', 'D16', 'D14', 'D15', 'A0', 'A1', 'A2', 'A3', 'D1', 'D0'],
    pinf: pmPin, label: 'Pro Micro (ATmega32U4)', artifact: '.hex', tree: 'qmk_firmware',
  },
};
function range(a, b) { const r = []; for (let i = a; i < b; i++) r.push(i); return r; }

// 必要な信号名リスト（circuit.py: signals 移植）
function signals(built, feat, split) {
  const s = [];
  for (let c = 0; c < built.C; c++) s.push('COL' + c);
  for (let r = 0; r < built.R; r++) s.push('ROW' + r);
  if (split) s.push('SDATA');
  for (let i = 0; i < feat.encoder; i++) s.push('ENC' + i + '_A', 'ENC' + i + '_B', 'ENC' + i + '_SW');
  if (feat.trackball) s.push('TB_SCLK', 'TB_SDIO', 'TB_NCS', 'TB_MOTION');
  if (feat.oled) s.push('I2C_SDA', 'I2C_SCL');
  return s;
}

function assignPins(mcuKey, built, feat, split) {
  const prof = MCU[mcuKey];
  const pool = prof.pool();
  const sigs = signals(built, feat, split);
  if (sigs.length > pool.length) {
    throw new Error(`GPIO不足: ${mcuKey} は ${pool.length}本、必要 ${sigs.length}本 (${sigs.join(', ')})`);
  }
  const assign = {};
  sigs.forEach((s, i) => { assign[s] = prof.pinf(pool[i]); });
  return { assign, sigs };
}

// ============================================================
// 4. キーコード（firmware.py: LABEL_KC / label_to_kc）
// ============================================================
const LABEL_KC = {
  Esc: 'KC_ESC', Tab: 'KC_TAB', Enter: 'KC_ENT', 'Back Space': 'KC_BSPC',
  BackSpace: 'KC_BSPC', Space: 'KC_SPC', Shift: 'KC_LSFT', Ctrl: 'KC_LCTL',
  Control: 'KC_LCTL', Alt: 'KC_LALT', Meta: 'KC_LGUI', Super: 'KC_LGUI',
  Hyper: 'KC_HYPR', Fn: 'MO(1)', Del: 'KC_DEL', Delete: 'KC_DEL',
  '-': 'KC_MINS', '=': 'KC_EQL', '[': 'KC_LBRC', ']': 'KC_RBRC',
  ';': 'KC_SCLN', "'": 'KC_QUOT', '`': 'KC_GRV', '\\': 'KC_BSLS',
  ',': 'KC_COMM', '.': 'KC_DOT', '/': 'KC_SLSH', '</,': 'KC_COMM', '>/.': 'KC_DOT',
  Up: 'KC_UP', Down: 'KC_DOWN', Left: 'KC_LEFT', Right: 'KC_RGHT',
  Num: 'KC_NUM', NumLock: 'KC_NUM', '*': 'KC_PAST', '+': 'KC_PPLS', Ent: 'KC_PENT',
};
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') LABEL_KC[c] = 'KC_' + c;
for (const d of '0123456789') LABEL_KC[d] = 'KC_' + d;
function labelToKC(label) {
  if (!label || label === '(blank)') return 'KC_NO';
  return LABEL_KC[label] || LABEL_KC[label.toUpperCase()] || 'KC_NO';
}

// ============================================================
// 5. kle_rows（firmware.py: kle_rows 移植）→ Vial/VIA用 KLE
// ============================================================
function kleRows(items) {
  const byRow = {};
  for (const it of items) (byRow[it.row] ||= []).push(it);
  const rowKeys = Object.keys(byRow).map(Number)
    .sort((a, b) => Math.min(...byRow[a].map(i => i.ky)) - Math.min(...byRow[b].map(i => i.ky)));
  const out = [];
  let penY = 0.0;
  for (const r of rowKeys) {
    const line = [];
    let cursorX = 0.0;
    const rowItems = [...byRow[r]].sort((a, b) => a.kx - b.kx);
    const rowTop = round(Math.min(...rowItems.map(i => i.ky)), 3);
    const firstDy = round(rowTop - penY, 3);
    penY = rowTop;
    rowItems.forEach((it, j) => {
      const props = {};
      const gap = round(it.kx - cursorX, 3);
      if (gap) props.x = gap;
      const dy = round(it.ky - penY, 3);
      if (j === 0 && firstDy) props.y = firstDy;
      else if (dy) { props.y = dy; penY = it.ky; }
      if (Math.abs(it.kw - 1.0) > 0.001) props.w = it.kw;
      if (Object.keys(props).length) line.push(props);
      line.push(`${it.row},${it.col}`);
      cursorX = it.kx + it.kw;
    });
    penY += 1.0;
    out.push(line);
  }
  return out;
}

// ============================================================
// 6. ファイル生成（firmware.py: gen 移植）
// ============================================================
function stableHash(str) { // Python hash() は不定なので安定な独自ハッシュ
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function generate(cfg) {
  const { name, mcu: mcuKey, split } = cfg;
  const feat = cfg.features;
  const prof = MCU[mcuKey];
  const { processor, bootloader, flavor } = prof;

  const parsed = parseKLE(cfg.kle);
  if (!parsed.keys.length) throw new Error('キーが0個です。KLE RAWを確認してください');
  const built = buildItems(parsed.keys, split);
  const { items, R, C } = built;
  const { assign } = assignPins(mcuKey, built, feat, split);

  const cols = range(0, C).map(c => assign['COL' + c]);
  const rows = range(0, R).map(r => assign['ROW' + r]);

  const layoutArr = items.map(it => {
    const o = { matrix: [it.row, it.col], x: it.kx, y: it.ky };
    if (Math.abs(it.kw - 1) > 0.001) o.w = it.kw;
    return o;
  });

  const vid = '0x4B42';
  const pid = '0x' + (stableHash(name) % 0xEFFF + 0x1000).toString(16).toUpperCase().padStart(4, '0');

  const features = {
    bootmagic: true, command: false, console: false,
    extrakey: true, mousekey: true, nkro: true,
  };
  if (flavor === 'vial') { features.via = true; features.vial = true; }
  else features.via = true;
  if (feat.encoder) features.encoder = true;
  if (feat.trackball) features.pointing_device = true;
  if (feat.oled) features.oled = true;

  const kb = {
    manufacturer: 'kbforge', keyboard_name: name, maintainer: 'kbforge',
    processor, bootloader, url: '',
    usb: { vid, pid, device_version: '1.0.0' },
    features,
    matrix_pins: { cols, rows },
    diode_direction: cfg.diode,
    layouts: { LAYOUT: { layout: layoutArr } },
  };
  if (feat.encoder) {
    kb.encoder = { rotary: range(0, feat.encoder).map(i => ({
      pin_a: assign['ENC' + i + '_A'], pin_b: assign['ENC' + i + '_B'], resolution: 4,
    })) };
  }
  const keyboardJson = JSON.stringify(kb, null, 4) + '\n';

  // ---- config.h ----
  const cfgLines = ['/* SPDX-License-Identifier: GPL-2.0-or-later */', '', '#pragma once', ''];
  if (flavor === 'vial') {
    const b = new Uint8Array(8);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b);
    else fillRand(b);
    const uid = [...b].map(x => '0x' + x.toString(16).toUpperCase().padStart(2, '0')).join(', ');
    cfgLines.push(`#define VIAL_KEYBOARD_UID {${uid}}`,
      '#define VIAL_INSECURE   // 開発用: アンロック不要（本番はコンボ設定推奨）', '');
  }
  if (feat.trackball) {
    const rot = 180;
    cfgLines.push('/* --- PMW3610 トラックボール（向きは実機で要確認） --- */');
    cfgLines.push(`#define POINTING_DEVICE_ROTATION_${rot}`);
    cfgLines.push('#define POINTING_DEVICE_INVERT_X');
    cfgLines.push(
      `#define POINTING_DEVICE_CS_PIN    ${assign['TB_NCS']}`,
      `#define POINTING_DEVICE_SCLK_PIN  ${assign['TB_SCLK']}`,
      `#define POINTING_DEVICE_SDIO_PIN  ${assign['TB_SDIO']}`,
      `#define POINTING_DEVICE_MOTION_PIN ${assign['TB_MOTION']}`,
      '#define POINTING_DEVICE_MOTION_PIN_ACTIVE_LOW',
      '#define POINTING_DEVICE_AUTO_MOUSE_ENABLE',
      '#define AUTO_MOUSE_TIME 600',
      '#define HOLD_ON_OTHER_KEY_PRESS', '');
  }
  if (split) {
    cfgLines.push('/* --- スプリット（1線シリアル: 要実機確認） --- */',
      `#define SOFT_SERIAL_PIN ${assign['SDATA']}`, '#define SPLIT_USB_DETECT', '');
  }
  const configH = cfgLines.join('\n') + '\n';

  // ---- rules.mk ----
  const rulesLines = flavor === 'vial'
    ? ['VIA_ENABLE = yes', 'VIAL_ENABLE = yes'] : ['VIA_ENABLE = yes'];
  if (feat.encoder) rulesLines.push('ENCODER_ENABLE = yes', 'ENCODER_MAP_ENABLE = yes');
  if (feat.trackball) rulesLines.push('POINTING_DEVICE_ENABLE = yes',
    'POINTING_DEVICE_DRIVER = custom', 'MOUSEKEY_ENABLE = yes',
    'SRC += lib/pmw3610/pmw3610.c', 'SRC += lib/pmw3610/custom_pointing_device.c');
  if (split) rulesLines.push('SPLIT_KEYBOARD = yes');
  const rulesMk = rulesLines.join('\n') + '\n';

  // ---- keymap.c ----
  let kcByPos = items.map(it => labelToKC(it.label));
  if (kcByPos.every(kc => kc === 'KC_NO')) {
    const seq = [...'QWERTYUIOPASDFGHJKLZXCVBNM'].map(c => 'KC_' + c)
      .concat([...'1234567890'].map(d => 'KC_' + d));
    kcByPos = items.map((_, i) => seq[i % seq.length]);
  }
  const layoutCall = kcs => {
    const rowsTxt = [];
    for (let i = 0; i < kcs.length; i += 6) rowsTxt.push(kcs.slice(i, i + 6).join(', '));
    return '    LAYOUT(\n        ' + rowsTxt.join(',\n        ') + '\n    )';
  };
  const km = ['// generated by kbfw-web (kbforge)', '#include QMK_KEYBOARD_H', '',
    'const uint16_t PROGMEM keymaps[][MATRIX_ROWS][MATRIX_COLS] = {',
    '    [0] =', layoutCall(kcByPos) + ',',
    '    [1] =', layoutCall(items.map(() => 'KC_TRNS')) + ',', '};', ''];
  if (feat.encoder) {
    const emap = [0, 1].map(L =>
      `    [${L}] = { ${range(0, feat.encoder).map(() => 'ENCODER_CCW_CW(KC_VOLD, KC_VOLU)').join(', ')} }`
    ).join(',\n');
    km.push('#if defined(ENCODER_MAP_ENABLE)',
      'const uint16_t PROGMEM encoder_map[][NUM_ENCODERS][NUM_DIRECTIONS] = {',
      emap, '};', '#endif', '');
    const swPins = range(0, feat.encoder).map(i => assign['ENC' + i + '_SW']);
    km.push('// --- エンコーダ押し込み(専用ピン, active low) ---',
      '// 既定: 押し込み=KC_MUTE。必要な機能に書き換えてください',
      `static const pin_t enc_sw_pins[] = { ${swPins.join(', ')} };`,
      `static const uint16_t enc_sw_kc[] = { ${swPins.map(() => 'KC_MUTE').join(', ')} };`,
      `static bool enc_sw_state[${swPins.length}];`, '',
      'void keyboard_pre_init_user(void) {',
      `    for (uint8_t i = 0; i < ${swPins.length}; i++) {`,
      '        gpio_set_pin_input_high(enc_sw_pins[i]);', '    }', '}', '',
      'void matrix_scan_user(void) {',
      `    for (uint8_t i = 0; i < ${swPins.length}; i++) {`,
      '        bool pressed = !gpio_read_pin(enc_sw_pins[i]);',
      '        if (pressed != enc_sw_state[i]) {',
      '            enc_sw_state[i] = pressed;',
      '            if (pressed) register_code16(enc_sw_kc[i]);',
      '            else         unregister_code16(enc_sw_kc[i]);',
      '        }', '    }', '}', '');
  }
  if (feat.trackball) {
    km.push('// トラックボール: Layer1でスクロール化 + オートマウス',
      'void keyboard_post_init_user(void) {',
      '    set_auto_mouse_layer(1);', '    set_auto_mouse_enable(true);', '}', '',
      'report_mouse_t pointing_device_task_user(report_mouse_t m) {',
      '    if (IS_LAYER_ON(1)) {',
      '        m.h = m.x; m.v = m.y; m.x = 0; m.y = 0;', '    }',
      '    return m;', '}', '');
  }
  const keymapC = km.join('\n') + '\n';

  // ---- vial.json / via.json ----
  const kle = kleRows(items);
  const matrixRows = split ? 2 * R : R;
  const upload = {
    name, vendorId: vid, productId: pid,
    matrix: { rows: matrixRows, cols: C },
    layouts: { keymap: kle },
  };
  let uploadName, uploadJson;
  if (flavor === 'vial') {
    upload.lighting = 'none';
    uploadName = 'vial.json';
  } else {
    upload.menus = [];
    uploadName = 'via.json';
  }
  uploadJson = JSON.stringify(upload, null, 4) + '\n';

  // ---- README ----
  const kbTarget = '~/' + prof.tree;
  const kmDir = flavor === 'vial' ? 'vial' : 'via';
  const fwKind = flavor === 'vial' ? 'Vial' : 'VIA / Remap';
  const rd = [
    `# ${name} ファームウェア（${fwKind}）`, '',
    `MCU: ${mcuKey} / processor: ${processor} / bootloader: ${bootloader}`, '',
    `マトリクス: ${matrixRows} rows x ${C} cols${split ? '（分割・左右で行オフセット）' : ''}`, '',
    '## セットアップ', '',
    `1. \`${kbTarget}/keyboards/${name}/\` にこのフォルダの中身を置く:`, '```',
    `KB=${kbTarget}/keyboards/${name}`,
    `mkdir -p $KB/keymaps/${kmDir}`,
    'cp keyboard.json config.h rules.mk $KB/',
    `cp keymap.c $KB/keymaps/${kmDir}/`,
  ];
  if (flavor === 'vial') rd.push(`cp ${uploadName} $KB/keymaps/${kmDir}/`);
  if (feat.trackball) rd.push('cp -r lib $KB/   # ← PMW3610ドライバ(このZIPに同梱済み)');
  rd.push('```', '', '## ビルド & 書き込み', '```', `cd ${kbTarget}`,
    `qmk compile -kb ${name} -km ${kmDir}`,
    `# 生成された ${prof.artifact} を BOOTSEL/リセットで書き込む`, '```', '',
    `## ${fwKind} で使う`, '');
  if (flavor === 'vial') {
    rd.push('- Vial アプリを開き、キーボードを接続',
      '- レイアウトは自動認識（vial.json はファームに内蔵済み）',
      '- キーマップ・エンコーダはGUIでその場で変更可');
  } else {
    rd.push('- https://remap-keys.app を開く',
      '- 右上メニューの **「Define a new custom keyboard」** で **via.json をアップロード**',
      '- その後キーボードを接続してGUIでキーマップ変更');
  }
  if (feat.trackball) {
    rd.push('', '## トラックボール', '',
      '- config.h の `POINTING_DEVICE_ROTATION_*` / `INVERT_X/Y` は tenkoro14/roBa 実績値(180+invert_x)。',
      '  **動かして向きが逆なら config.h を調整**して再ビルド',
      '- Layer1 でボール=スクロール、オートマウスで自動レイヤ切替',
      `- PMW3610ドライバ(lib/pmw3610/*)は **このZIPに同梱済み**（${flavor === 'vial' ? 'init=void版 / vial-qmk用' : 'init=bool版 / qmk_firmware用'}）。`,
      '  ライセンス・出典は lib/pmw3610/CREDITS.md を参照（GPL-2.0-or-later）');
  }
  const readme = rd.join('\n') + '\n';

  const files = {};
  // ---- PMW3610 ドライバ同梱（MCUに応じ正しい版を封入 / GPL-2.0-or-later） ----
  if (feat.trackball && typeof window !== 'undefined'
      && window.PMW3610_DRIVERS && window.PMW3610_DRIVERS[flavor]) {
    const drv = window.PMW3610_DRIVERS[flavor];
    for (const fn of Object.keys(drv)) files[`lib/pmw3610/${fn}`] = b64ToText(drv[fn]);
    if (window.PMW3610_CREDITS_B64) files['lib/pmw3610/CREDITS.md'] = b64ToText(window.PMW3610_CREDITS_B64);
  }
  files['keyboard.json'] = keyboardJson;
  files['config.h'] = configH;
  files['rules.mk'] = rulesMk;
  files[`keymaps/${kmDir}/keymap.c`] = keymapC;
  files[`keymaps/${kmDir}/${uploadName}`] = uploadJson;
  files['README_firmware.md'] = readme;

  return {
    files, items, built, cols, rows, assign, vid, pid,
    matrixRows, C, R, uploadName, flavor, fwKind,
    stats: { keys: items.length, rows: R, cols: C, matrixRows, split, mcu: mcuKey },
  };
}

function fillRand(arr) { for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256); }

// base64 → UTF-8 テキスト（同梱ドライバ/クレジットの復元用）
function b64ToText(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

// ============================================================
// 7. 最小 ZIP ライタ（store, 無圧縮・依存ゼロ）
// ============================================================
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function makeZip(fileMap) {
  const enc = new TextEncoder();
  const chunks = [], central = [];
  let offset = 0;
  const u16 = v => [v & 0xFF, (v >> 8) & 0xFF];
  const u32 = v => [v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF, (v >>> 24) & 0xFF];
  for (const [path, text] of Object.entries(fileMap)) {
    const data = enc.encode(text);
    const nameB = enc.encode(path);
    const crc = crc32(data);
    const local = [].concat(u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0),
      u32(crc), u32(data.length), u32(data.length), u16(nameB.length), u16(0));
    chunks.push(new Uint8Array(local), nameB, data);
    const cen = [].concat(u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0),
      u32(crc), u32(data.length), u32(data.length), u16(nameB.length),
      u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset));
    central.push(new Uint8Array(cen), nameB);
    offset += local.length + nameB.length + data.length;
  }
  let cenSize = 0; central.forEach(c => cenSize += c.length);
  const end = new Uint8Array([].concat(u32(0x06054b50), u16(0), u16(0),
    u16(Object.keys(fileMap).length), u16(Object.keys(fileMap).length),
    u32(cenSize), u32(offset), u16(0)));
  return new Blob([...chunks, ...central, end], { type: 'application/zip' });
}

// ============================================================
// 8. UI
// ============================================================
const SAMPLE_KLE = `["Q","W","E","R","T"],
["A","S","D","F","G"],
["Z","X","C","V","B"],
[{"x":2},"Space","Fn"]`;

const ROW_COLORS = ['#4f7cff', '#e0554f', '#2fae66', '#c9871f', '#8b57d6',
  '#1c9ea6', '#d1497e', '#6b7280'];

function $(id) { return document.getElementById(id); }

function readConfig() {
  return {
    name: ($('name').value.trim() || 'mykeyboard').replace(/[^a-zA-Z0-9_]/g, '_'),
    kle: $('kle').value,
    mcu: $('mcu').value,
    split: $('split').checked,
    diode: $('diode').value,
    features: {
      encoder: parseInt($('encoder').value, 10) || 0,
      trackball: $('trackball').checked,
      oled: $('oled').checked,
    },
  };
}

let LAST = null;

function run() {
  const errBox = $('error');
  errBox.style.display = 'none'; errBox.textContent = '';
  try {
    const cfg = readConfig();
    const res = generate(cfg);
    LAST = { cfg, res };
    renderPreview(res);
    renderPins(res);
    renderFiles(res);
    $('output').style.display = 'block';
    if (res.stats.warn) { /* noop */ }
  } catch (e) {
    errBox.textContent = '⚠ ' + e.message;
    errBox.style.display = 'block';
    $('output').style.display = 'none';
    console.error(e);
  }
}

function renderPreview(res) {
  const items = res.items;
  const U = 46; // px per u
  const pad = 10;
  const maxX = Math.max(...items.map(i => i.kx + i.kw));
  const maxY = Math.max(...items.map(i => i.ky + 1));
  const w = maxX * U + pad * 2, h = maxY * U + pad * 2;
  let svg = `<svg viewBox="0 0 ${w} ${h}" width="${Math.min(w, 720)}" xmlns="http://www.w3.org/2000/svg">`;
  for (const it of items) {
    const x = pad + it.kx * U, y = pad + it.ky * U;
    const kw = it.kw * U - 3, kh = U - 3;
    const fill = ROW_COLORS[it.physRow % ROW_COLORS.length];
    svg += `<rect x="${x}" y="${y}" width="${kw}" height="${kh}" rx="5" fill="${fill}" opacity="0.85"/>`;
    svg += `<text x="${x + kw / 2}" y="${y + 15}" font-size="11" fill="#fff" text-anchor="middle" font-family="sans-serif">${escapeXml(it.label === '(blank)' ? '' : it.label)}</text>`;
    svg += `<text x="${x + kw / 2}" y="${y + kh - 6}" font-size="9" fill="#fff" text-anchor="middle" opacity="0.8" font-family="monospace">${it.row},${it.col}</text>`;
  }
  svg += '</svg>';
  $('preview').innerHTML = svg;
  const s = res.stats;
  $('stats').textContent =
    `${s.keys}キー / ピン用マトリクス ${s.rows}行×${s.cols}列` +
    (s.split ? ` / 分割 (Vial側マトリクス ${res.matrixRows}行)` : '') +
    ` / MCU ${s.mcu} / ${res.fwKind}`;
}

function renderPins(res) {
  const rowsHtml = [];
  res.cols.forEach((p, i) => rowsHtml.push(`<tr><td>COL${i}</td><td class="pin">${p}</td></tr>`));
  res.rows.forEach((p, i) => rowsHtml.push(`<tr><td>ROW${i}</td><td class="pin">${p}</td></tr>`));
  for (const [k, v] of Object.entries(res.assign)) {
    if (/^(COL|ROW)\d+$/.test(k)) continue;
    rowsHtml.push(`<tr><td>${k}</td><td class="pin">${v}</td></tr>`);
  }
  $('pins').innerHTML = `<table><thead><tr><th>信号</th><th>ピン</th></tr></thead><tbody>${rowsHtml.join('')}</tbody></table>`;
}

function renderFiles(res) {
  const names = Object.keys(res.files);
  const tabs = names.map((n, i) =>
    `<button class="tab${i === 0 ? ' active' : ''}" data-f="${escapeXml(n)}">${escapeXml(n)}</button>`).join('');
  $('tabs').innerHTML = tabs;
  document.querySelectorAll('.tab').forEach(btn => btn.onclick = () => {
    document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    showFile(btn.dataset.f);
  });
  showFile(names[0]);
}

function showFile(name) {
  const text = LAST.res.files[name];
  $('filecontent').textContent = text;
  $('copybtn').onclick = () => { navigator.clipboard.writeText(text); flash($('copybtn'), 'コピー済'); };
}

function flash(el, msg) { const o = el.textContent; el.textContent = msg; setTimeout(() => el.textContent = o, 1200); }

function downloadZip() {
  if (!LAST) return;
  const blob = makeZip(LAST.res.files);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = LAST.cfg.name + '_firmware.zip';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function escapeXml(s) {
  return String(s).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
}

window.addEventListener('DOMContentLoaded', () => {
  $('kle').value = SAMPLE_KLE;
  $('gen').onclick = run;
  $('zip').onclick = downloadZip;
  $('sample').onclick = () => { $('kle').value = SAMPLE_KLE; };
  run();
});
