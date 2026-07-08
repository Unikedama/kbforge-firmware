# kbforge-firmware（kbfw-web）

**KLE を貼るだけで QMK ファーム一式をブラウザで生成するツール。**
[keyboard-layout-editor.com](https://keyboard-layout-editor.com) の Raw data を貼り付けると、
`keyboard.json` / `config.h` / `rules.mk` / `keymap.c` / `vial.json`(または `via.json`) / `README`
を作って ZIP で落とせます。**サーバもネットも AI も実行時に使わない**、HTML + JS だけの純・静的ツールです。

> 🔗 **ライブデモ**: <https://unikedama.github.io/kbforge-firmware/>
> （GitHub Pages 有効化後に動きます。ユーザー名が異なる場合はこの URL を差し替えてください）

---

## 特長

- **ブラウザ完結**: `index.html` を開くだけ。インストール不要、オフライン可。
- **QMK 対応**: RP2040-Zero → **Vial** / Pro Micro → **VIA・Remap**。
- **配置プレビュー**: KLE をパースして 1u グリッドで表示、各キーに電気マトリクスの `row,col` を表示。
- **分割対応**: 最大 x ギャップで左右自動分割。右手基準・左手は行オフセット（標準の QMK split 規約）。
- **機能**: エンコーダ（EC12）、PMW3610 トラックボール、OLED。
- **PMW3610 ドライバ自動同梱**: 選んだ MCU に合う版を ZIP に封入（後述）。コピー作業ゼロで `qmk compile` 可能。

## 使い方

1. `index.html` をブラウザで開く（またはライブデモを開く）。
2. KLE の **Raw data** タブの中身を貼り付ける。
3. MCU / スプリット / ダイオード向き / 機能を選ぶ。
4. 「ファーム一式を生成」→ プレビュー・ピン割当・ファイルを確認 → **ZIP ダウンロード**。
5. ZIP を QMK ツリーの `keyboards/<名前>/` に展開して `qmk compile`（手順は同梱 README に記載）。

ローカルで配信する場合:

```bash
python3 -m http.server 8000    # → http://localhost:8000
```

## 対応 / 未対応

| | 状態 |
|---|---|
| QMK (RP2040/Vial・ProMicro/VIA) | ✅ |
| 非分割 / 分割 / エンコーダ / トラックボール / OLED | ✅ |
| ZMK / 無線 (nRF・ESP32) | ⛔ 未対応（devicetree・west 等が必要。次の拡張点） |
| KLE のキー回転 (`r`/`rx`/`ry`) | ⛔ 未対応（警告して無視） |
| KiCad 基板データ (.kicad_pcb / ガーバー) | ⛔ 対象外（基板生成は別ツール） |

## PMW3610 トラックボールドライバについて（重要）

トラックボールを有効にすると、QMK 用の C ドライバ（`lib/pmw3610/`）を **ZIP に自動同梱**します。
QMK は途中で `pointing_device_driver.init` の型を `void → bool` に変更したため、
選んだ MCU に合わせて**正しい版だけ**を封入します:

- **RP2040-Zero（Vial / vial-qmk ツリー）** … `init` が **void** の版
- **Pro Micro（VIA / qmk_firmware ツリー）** … `init` が **bool** の版

別ツリーの版を使うとコンパイルエラー（関数ポインタ型不一致）になります。
将来 QMK が API を再変更した場合は、使用中ツリーの最新ドライバに差し替えてください。

## ライセンス

- 本リポジトリ全体: **GPL-2.0-or-later**（[LICENSE](LICENSE)）。
- 同梱する PMW3610 ドライバも GPL-2.0-or-later。出典・著作権は [CREDITS.md](CREDITS.md) を参照:
  - `pmw3610.c` / `pmw3610.h` … [inorichi/zmk-pmw3610-driver](https://github.com/inorichi/zmk-pmw3610-driver) 由来（ZMK→QMK 移植）
  - `custom_pointing_device.c` … Copyright 2025 cormoran707

各ドライバファイル先頭の SPDX ヘッダ・著作権表示は削除しないでください。

## クレジット

ファーム生成ロジックは自作キーボード自動設計システム **kbforge** の Python 実装
（`kle.py` / `mcu.py` / `circuit.py` / `firmware.py`）をブラウザ向けに移植したものです。
