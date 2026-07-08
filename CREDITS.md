# クレジット & サードパーティ表記

## PMW3610 トラックボールドライバ（トラックボール有効時に生成 ZIP へ同梱）

本ツールは、トラックボール機能を選んだ際に以下の C ドライバを生成 ZIP の `lib/pmw3610/` に同梱します。
これらは第三者の著作物で、**GPL-2.0-or-later** の下で再配布しています。

| ファイル | 出典 / 著作権 |
|---|---|
| `pmw3610.c` / `pmw3610.h` | based on [inorichi/zmk-pmw3610-driver](https://github.com/inorichi/zmk-pmw3610-driver)（ZMK 用ドライバを QMK へ移植） |
| `custom_pointing_device.c` | Copyright 2025 cormoran707 |

- 各ファイル先頭の `SPDX-License-Identifier: GPL-2.0-or-later` および著作権表示はそのまま保持しています。
- ライセンス全文: <https://www.gnu.org/licenses/old-licenses/gpl-2.0.html>
- このリポジトリの `drivers.js` は、これらドライバを base64 で保持したものです。

## ファーム生成ロジック

自作キーボード自動設計システム **kbforge** の Python 実装
（`kle.py` / `mcu.py` / `circuit.py` / `firmware.py`）をブラウザ向けに移植しています。
