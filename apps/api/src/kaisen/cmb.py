"""Read one bounded PDF on stdin. Never persist bank data or emit it to stderr."""
import base64
import io
import json
import re
import resource
import subprocess
import sys
import xml.etree.ElementTree as ET
from PIL import Image, ImageDraw

resource.setrlimit(resource.RLIMIT_AS, (512 << 20, 512 << 20))
resource.setrlimit(resource.RLIMIT_CPU, (36, 36))


def png(im):
    buf = io.BytesIO()
    im.save(buf, "PNG")
    if buf.tell() >= 3 << 20:
        raise ValueError()
    return base64.b64encode(buf.getvalue()).decode()


def annotate():
    im = Image.open(sys.stdin.buffer).convert("RGB")
    out = Image.new("RGB", (im.width, im.height + 54), "white")
    out.paste(im)
    ImageDraw.Draw(out).text((12, im.height+8), sys.argv[1], fill="black", font_size=22)
    print(png(out))



def rectangles(im):
    # Use the red channel so the red bank seal does not become a frame edge.
    dark = im.getchannel("R").point(lambda x: 255 if x < 155 else 0)
    bands = []
    for y in range(im.height):
        row = dark.crop((0, y, im.width, y+1))
        bounds = row.getbbox()
        if not bounds:
            continue
        left, _, right, _ = bounds
        width = right-left
        if width <= im.width*.65 or row.histogram()[255] < width*.985:
            continue
        if bands and y == bands[-1][1]:
            bands[-1][1] = y+1
        else:
            bands.append([y, y+1, left, right])
    if len(bands) not in (2, 4):
        raise ValueError()
    last = 0
    for top, bottom in zip(bands[::2], bands[1::2]):
        y, _, x, right = top
        end = bottom[1]
        height = end-y
        if height <= im.height*.15 or max(abs(x-bottom[2]), abs(right-bottom[3])) > 4:
            raise ValueError()
        for side in (x, right-1):
            if not any(dark.crop((col, y, col+1, end)).histogram()[255] >= height*.985
                       for col in range(side-3,side+4)):
                raise ValueError()
        if y-12 < last or end+12 > im.height or x<12 or right+12>im.width:
            raise ValueError()
        last = end+12
        card=im.crop((x-12,y-12,right+12,end+12))
        # Reject non-white borders rather than silently clipping a stamp or a second card.
        gray=card.convert("L")
        w,h=gray.size
        for box in [(0,0,w,6),(0,h-6,w,h),(0,0,6,h),(w-6,0,w,h)]:
            if gray.crop(box).getextrema()[0]<215:
                raise ValueError()
        yield im.crop((x,y,right,end)),card


def recognize(parts, lang, allowed="", psm=7):
    # Group per-field crops as TIFF pages to reuse the same language model.
    buf = io.BytesIO()
    parts[0].save(buf, "TIFF", save_all=True, append_images=parts[1:])
    cmd = ["tesseract", "stdin", "stdout", "-l", lang, "--psm", str(psm)]
    if allowed:
        cmd.extend(["-c", "tessedit_char_whitelist=" + allowed])
    result = subprocess.check_output(cmd, input=buf.getvalue(), timeout=15, stderr=subprocess.DEVNULL)
    lines = [re.sub(r"\s+", "", x) for x in result.decode().split("\f")]
    if len(lines) != len(parts) or not all(lines):
        raise ValueError()
    return lines


def image_receipt(frame, card):
    # Coordinates are normalized to the bank's fixed 220 dpi print grid.
    scale = frame.width / 1646
    if abs(frame.height / scale - 732) > 18:
        raise ValueError()
    red = frame.getchannel("R")

    def field(box, zoom=2):
        part = red.crop(tuple(round(i * scale) for i in box))
        return part.resize((part.width * zoom, part.height * zoom))

    gray = red.point(lambda x: 0 if x < 165 else 255)
    text, = recognize([gray.crop((8, 8, gray.width-8, gray.height-8))], "chi_sim+eng", psm=6)
    if (any(label in text for label in ("交易查询", "借方", "余额"))
            or not all(label in text for label in ("收款账号", "收款人", "交易金额", "回单编号"))):
        raise ValueError()

    title, name, date, bank, payer, summary = recognize([
        field((580, 78, 880, 153)), field((776, 338, 1250, 374)),
        field((213, 157, 520, 194)), field((240, 375, 1490, 410)),
        field((776, 265, 1480, 301)), field((213, 482, 920, 518))
    ], "chi_sim")
    if title != "出账回单" or not re.fullmatch(r"\d{4}年\d{1,2}月\d{1,2}日", date):
        raise ValueError()

    digits = "0123456789"
    account, number, payer_account, flow = recognize([
        field((211, 338, 536, 374)), field((651, 671, 1000, 712)),
        field((211, 265, 540, 301)), field((777, 194, 1130, 231))
    ], "eng", digits+"ABCDEFGHIJKLMNOPQRSTUVWXYZ")
    amount, = recognize([field((293, 411, 527, 448))], "eng", "CNY"+digits+".")
    reference = field((240, 517, 670, 559), 3).point(lambda x: 255 if x>175 else 0)
    ref, = recognize([reference], "eng", "KS"+digits+"ABCDEF")
    # Never let a damaged reference fall through to a weaker amount-only match.
    if (not re.fullmatch(r"CNY\d+\.\d{2}", amount) or not re.fullmatch(r"\d{12,19}", account)
            or not re.fullmatch(r"KS[A-F0-9]{24}", ref)
            or not re.fullmatch(r"[A-Z0-9]{13}", number)):
        raise ValueError()
    return dict(date=date, payerAccount=payer_account, payerName=payer, payeeAccount=account,
                payeeName=name, payeeBank=bank, amount=amount[3:], summary=summary,
                bizRef=ref, receiptNo=number, txFlow=flow, image=png(card))


def parse(data):
    def run(*args):
        return subprocess.check_output(args, input=data, timeout=10, stderr=subprocess.DEVNULL)

    info = run("pdfinfo", "-").decode(errors="ignore")
    pages = int(re.search(r"Pages:\s+(\d+)", info)[1])
    if not 1 <= pages <= 30:
        raise ValueError()
    doc = ET.fromstring(run("pdftotext", "-bbox-layout", "-", "-"))
    cards = []
    for page_no, page in enumerate(doc.findall(".//{*}page"), 1):
        lines = sorted((float(l.get("yMin")), "".join("".join(w.itertext()) for w in l.findall("{*}word")).replace(" ", "").replace("：", ":")) for l in page.findall(".//{*}line"))
        text = "".join(v for _, v in lines)
        if max(float(page.get(k)) for k in ["width", "height"]) > 1300:
            raise ValueError()
        opts = ["pdftoppm", "-f", str(page_no), "-l", str(page_no), "-singlefile", "-png", "-r"]
        if not text.strip():
            im=Image.open(io.BytesIO(run(*opts,"220","-"))).convert("RGB")
            cards.extend(image_receipt(frame, card) for frame, card in rectangles(im))
            continue
        if "出账回单" not in text or "招商银行" not in text or ("借方" in text and "余额" in text):
            raise ValueError()
        titles = [y for y, v in lines if v == "出账回单"]
        if not titles or len(titles) != text.count("回单编号") or len(titles) != text.count("收款账号"):
            raise ValueError()
        im = Image.open(io.BytesIO(run(*opts,"180","-"))).convert("RGB")
        mask = im.convert("L").point(lambda p: 255 if p < 200 else 0)
        edges = []
        for i in range(im.height):
            row = mask.crop((0, i, im.width, i+1))
            if row.histogram()[255] > im.width * .70:
                edges.append(i)
        previous = -1
        for y in titles:
            top = max(i for i in edges if i < y*2.5)
            footer = min(a for a,v in lines if a > y and v.startswith("回单编号:"))
            bottom = min(i for i in edges if i > footer*2.5)
            if top <= previous or bottom-top < 260:
                raise ValueError()
            previous = bottom
            body = [v for a, v in lines if top < a*2.5 < bottom]
            def get(key, optional=False):
                values = [v.split(":",1)[1] for v in body if v.startswith(key+":")]
                if not values and optional:
                    return ""
                if len(values)!=1 or (not optional and not values[0]):
                    raise ValueError()
                return values[0]
            amount = get("交易金额(小写)").replace(",", "")
            if not re.fullmatch(r"CNY\d+\.\d{2}",amount):
                raise ValueError()
            # Stop at the first run of white scanlines outside the frame, including seal overhang.
            def margin(start, step):
                blank=0
                for j in range(start, start+step*95, step):
                    if not 0<=j<im.height:
                        break
                    blank=0 if mask.crop((0,j,im.width,j+1)).getbbox() else blank+1
                    if blank==12:
                        return j
                raise ValueError()
            a,b=margin(top,-1),margin(bottom,1)
            box=mask.crop((0,a,im.width,b)).getbbox()
            left=max(0,box[0]-12)
            right=min(im.width,box[2]+12)
            crop=im.crop((left,a,right,b))
            cards.append(dict(date=get("交易日期"), payerAccount=get("付款账号"), payerName=get("付款人"),
                payeeAccount=get("收款账号"), payeeName=get("收款人"), payeeBank=get("收款开户行"),
                amount=amount[3:], summary=get("交易摘要",True), bizRef=get("业务参考号",True),
                receiptNo=get("回单编号"), txFlow=get("交易流水"), image=png(crop)))
    if not cards or len(cards)>100:
        raise ValueError()
    print(json.dumps(cards))


try:
    annotate() if len(sys.argv)>1 else parse(sys.stdin.buffer.read())
except (subprocess.TimeoutExpired, OSError, MemoryError):
    sys.exit(3)
except Exception:
    sys.exit(2)
