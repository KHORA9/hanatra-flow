import ctypes
from ctypes import wintypes
from PIL import ImageGrab

user32 = ctypes.windll.user32
EnumWindows = user32.EnumWindows
EnumChildWindows = user32.EnumChildWindows
EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
GetWindowTextW = user32.GetWindowTextW
GetWindowTextLengthW = user32.GetWindowTextLengthW
IsWindowVisible = user32.IsWindowVisible
GetWindowRect = user32.GetWindowRect
GetClassNameW = user32.GetClassNameW
GetClientRect = user32.GetClientRect
ClientToScreen = user32.ClientToScreen


class RECT(ctypes.Structure):
    _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]


class POINT(ctypes.Structure):
    _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]


def title(hwnd):
    n = GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(n + 1)
    GetWindowTextW(hwnd, buf, n + 1)
    return buf.value


def classname(hwnd):
    buf = ctypes.create_unicode_buffer(256)
    GetClassNameW(hwnd, buf, 256)
    return buf.value


def rect(hwnd):
    r = RECT()
    GetWindowRect(hwnd, ctypes.byref(r))
    return r.left, r.top, r.right, r.bottom


flow = None


def find(hwnd, _lparam):
    global flow
    if IsWindowVisible(hwnd) and "HANATRA Flow" in title(hwnd):
        flow = hwnd
        return False
    return True


EnumWindows(EnumWindowsProc(find), 0)
if not flow:
    raise SystemExit("NO FLOW")

fl = rect(flow)
print("FLOW_WINDOW", fl, "size", fl[2] - fl[0], fl[3] - fl[1])
cr = RECT()
GetClientRect(flow, ctypes.byref(cr))
pt = POINT(0, 0)
ClientToScreen(flow, ctypes.byref(pt))
print("CLIENT origin", pt.x, pt.y, "client size", cr.right, cr.bottom)

children = []


def child(hwnd, _lparam):
    if IsWindowVisible(hwnd):
        r = rect(hwnd)
        children.append((classname(hwnd), title(hwnd)[:60], r, r[2] - r[0], r[3] - r[1]))
    return True


EnumChildWindows(flow, EnumWindowsProc(child), 0)
print("CHILD_COUNT", len(children))
for c in children:
    print(c[0], repr(c[1]), "rect", c[2], "size", c[3], c[4])

print("--- overlapping top-level ---")


def top(hwnd, _lparam):
    if not IsWindowVisible(hwnd) or hwnd == flow:
        return True
    r = rect(hwnd)
    if r[2] < fl[0] or r[0] > fl[2] or r[3] < fl[1] or r[1] > fl[3]:
        return True
    cn = classname(hwnd)
    t = title(hwnd)[:50]
    if any(k in cn for k in ("Chrome", "WebView", "Window", "Intermediate")) or t:
        w, h = r[2] - r[0], r[3] - r[1]
        if w > 50 and h > 50:
            print(cn, repr(t), "rect", r, "size", w, h)
    return True


EnumWindows(EnumWindowsProc(top), 0)

img = ImageGrab.grab(bbox=fl)
out = r"D:\HANATRA\hanatra-flow\smoke-08-scale-before.png"
img.save(out)
print("saved", out, img.size)
