#!/usr/bin/env python3
from pathlib import Path
import sys
from PIL import Image, ImageDraw

root = Path(__file__).resolve().parent
render_dir = root / (sys.argv[1] if len(sys.argv) > 1 else "render")
pages = sorted(render_dir.glob("page-*.png"))
thumb_w = 300
thumb_h = 425
margin = 18
label_h = 24
cols = 3
rows = 2

for sheet_index in range((len(pages) + cols * rows - 1) // (cols * rows)):
    selected = pages[sheet_index * cols * rows:(sheet_index + 1) * cols * rows]
    canvas = Image.new("RGB", (cols * (thumb_w + margin) + margin, rows * (thumb_h + label_h + margin) + margin), "white")
    draw = ImageDraw.Draw(canvas)
    for position, path in enumerate(selected):
        image = Image.open(path).convert("RGB")
        image.thumbnail((thumb_w, thumb_h))
        col = position % cols
        row = position // cols
        x = margin + col * (thumb_w + margin) + (thumb_w - image.width) // 2
        y = margin + row * (thumb_h + label_h + margin)
        canvas.paste(image, (x, y))
        draw.text((margin + col * (thumb_w + margin), y + thumb_h + 4), path.stem, fill="black")
    canvas.save(root / f"{render_dir.name}-contact-{sheet_index + 1}.png")
