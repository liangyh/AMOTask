# -*- coding: utf-8 -*-
# 生成托盘图标：看板的三根竖条。结果是 src/trayIcon.ts 里内嵌的三段 base64。
# mac 用黑色的模板图（1x 和 2x），系统按菜单栏的深浅自己着色；Windows 用 32 像素、蓝底白条的。
# 用法（在仓库根目录）：python3 apps/desktop/scripts/gen-tray-icon.py > apps/desktop/src/trayIcon.ts
# 只用标准库，不依赖图像处理的包。
import base64
import struct
import zlib


def png(w, h, pixel):
    """把 pixel(x, y) -> (r, g, b, a) 画成一张 PNG。"""
    raw = b''.join(b'\x00' + bytes(v for x in range(w) for v in pixel(x, y)) for y in range(h))

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xFFFFFFFF)

    header = struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')


def rounded(x, y, x0, y0, x1, y1, r):
    """像素 (x, y) 被圆角矩形盖住多少（0 到 1）。4x4 超采样，边缘才不会有锯齿。"""
    hit = 0
    for sy in range(4):
        for sx in range(4):
            px, py = x + (sx + 0.5) / 4, y + (sy + 0.5) / 4
            if not (x0 <= px <= x1 and y0 <= py <= y1):
                continue
            cx = min(max(px, x0 + r), x1 - r)
            cy = min(max(py, y0 + r), y1 - r)
            if (px - cx) ** 2 + (py - cy) ** 2 <= r * r:
                hit += 1
    return hit / 16


def mac(scale):
    # 16 点的画布上三根竖条：(左边, 底边)，宽 3.2，顶边 2.5
    bars = [(3, 13), (6.75, 10), (10.5, 12)]
    n = 16 * scale

    def pixel(x, y):
        cover = max(rounded(x, y, bx * scale, 2.5 * scale, (bx + 3.2) * scale, by * scale, 0.9 * scale) for bx, by in bars)
        return (0, 0, 0, round(255 * cover))

    return png(n, n, pixel)


def win(scale):
    # 蓝底圆角方块上的白色竖条，条子比 mac 的略小一圈
    bars = [(3.6, 12.4), (6.9, 9.8), (10.2, 11.4)]
    blue = (0x3A, 0x69, 0xD9)
    n = 16 * scale

    def pixel(x, y):
        bg = rounded(x, y, 0.5 * scale, 0.5 * scale, 15.5 * scale, 15.5 * scale, 3.5 * scale)
        fg = max(rounded(x, y, bx * scale, 3.6 * scale, (bx + 2.2) * scale, by * scale, 0.7 * scale) for bx, by in bars)
        r, g, b = (round(c * (1 - fg) + 255 * fg) for c in blue)
        return (r, g, b, round(255 * max(bg, fg)))

    return png(n, n, pixel)


def b64(data):
    return base64.b64encode(data).decode()


print('// 托盘图标，由 scripts/gen-tray-icon.py 生成后内嵌在这里：桌面壳打成一个文件，不用另带图片资源。')
print('// mac 是黑色的模板图（1x 和 2x），系统按菜单栏的深浅自己着色；Windows 是 32 像素带底色的。')
print("export const TRAY_MAC_1X = '%s';" % b64(mac(1)))
print("export const TRAY_MAC_2X = '%s';" % b64(mac(2)))
print("export const TRAY_WIN = '%s';" % b64(win(2)))
