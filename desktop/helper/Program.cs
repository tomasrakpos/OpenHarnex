// SkyHelper — native Windows helper for SkyHarnex.
// Protocol: newline-delimited JSON on stdin/stdout.
//   request:  {"id":1,"cmd":"capture","title":"...","privateApp":"..."}
//   response: {"id":1,"ok":true,"result":{...}} | {"id":1,"ok":false,"error":"..."}
//   events:   {"event":"killSwitch"}
// The helper only ever executes schema-validated actions forwarded by the
// Electron main process (which got them from the renderer agent). It never
// sees API keys. Screenshot frames are JPEG, downscaled, with password
// fields blacked out using UI Automation rectangles before they leave
// this process.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Whisper.net;

namespace SkyHelper
{
    internal static class Program
    {
        private static readonly object OutLock = new object();
        private static volatile bool stopped;
        private static IntPtr hookId = IntPtr.Zero;
        private static LowLevelKeyboardProc hookProc;
        private static long lastEscTick;

        // Built-in voice typing (sky.8): one whisper.cpp runtime inside the
        // helper via Whisper.net. The model file (ggml-large-v3-turbo-q5_0 or
        // any ggml the user already has) is loaded once and reused; audio
        // arrives as base64 PCM16/16 kHz from the renderer's mic capture.
        private static WhisperFactory whisperFactory;
        private static WhisperProcessor whisperProcessor;
        private static readonly object whisperLock = new object();
        private static string whisperModelPath = "";
        private static string whisperLanguage = "";

        private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);

        [STAThread]
        private static void Main()
        {
            // Per-Monitor V2 DPI awareness (also in app.manifest).
            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { /* older OS */ }

            // Stdin reader on a background thread; the main thread pumps
            // WinForms messages so the low-level Esc hook fires.
            var reader = new Thread(ReadLoop) { IsBackground = true, Name = "sky-stdin" };
            reader.Start();
            InstallEscHook();
            Application.Run();
        }

        /* ---------------- protocol ---------------- */

        private static void WriteLine(string json)
        {
            lock (OutLock)
            {
                Console.Out.WriteLine(json);
                Console.Out.Flush();
            }
        }

        private static void EmitKillSwitch()
        {
            stopped = true;
            WriteLine("{\"event\":\"killSwitch\"}");
        }

        private static void ReadLoop()
        {
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                if (string.IsNullOrWhiteSpace(line)) continue;
                try { Handle(line); }
                catch (Exception ex)
                {
                    // Never leak stack traces with machine details to logs;
                    // structured error only.
                    WriteLine("{\"id\":0,\"ok\":false,\"error\":\"" + Escape(ex.Message) + "\"}");
                }
            }
        }

        private static string Escape(string s)
        {
            return (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\n", " ");
        }

        private static void Handle(string line)
        {
            using (var doc = JsonDocument.Parse(line))
            {
                var root = doc.RootElement;
                long id = root.TryGetProperty("id", out var idEl) ? idEl.GetInt64() : 0;
                string cmd = root.TryGetProperty("cmd", out var cmdEl) ? cmdEl.GetString() : "";
                try
                {
                    object result;
                    switch (cmd)
                    {
                        case "ping":
                            result = DoPing();
                            break;
                        case "capture":
                            stopped = false; // a fresh observation re-arms the helper for a new task
                            result = DoCapture(root);
                            break;
                        case "windows":
                            result = DoWindows();
                            break;
                        case "execute":
                            result = DoExecute(root);
                            break;
                        case "kill":
                            // In-app / MCP stop: latch the same flag the Esc×2
                            // hook sets so nothing queued gets typed or clicked.
                            // Deliberately does NOT emit the killSwitch event —
                            // the caller initiated this stop itself.
                            stopped = true;
                            result = Ok();
                            break;
                        case "stt.load":
                            result = SttLoad(root);
                            break;
                        case "stt.transcribe":
                            result = SttTranscribe(root);
                            break;
                        default:
                            throw new InvalidOperationException("unknown cmd: " + cmd);
                    }
                    WriteLine("{\"id\":" + id + ",\"ok\":true,\"result\":" + JsonSerializer.Serialize(result) + "}");
                }
                catch (Exception ex)
                {
                    WriteLine("{\"id\":" + id + ",\"ok\":false,\"error\":\"" + Escape(ex.Message) + "\"}");
                }
            }
        }

        /* ---------------- commands ---------------- */

        private static object DoPing()
        {
            bool elevated = false;
            try
            {
                var ident = System.Security.Principal.WindowsIdentity.GetCurrent();
                var principal = new System.Security.Principal.WindowsPrincipal(ident);
                elevated = principal.IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator);
            }
            catch { /* report false */ }
            return new
            {
                version = "1.0.0",
                elevated,
                os = Environment.OSVersion.VersionString,
            };
        }

        private static bool GetStr(JsonElement root, string name, out string value)
        {
            value = null;
            if (root.TryGetProperty(name, out var el) && el.ValueKind == JsonValueKind.String)
            {
                value = el.GetString();
                return true;
            }
            return false;
        }

        /* ---------------- built-in voice typing (whisper) ---------------- */

        private static object SttLoad(JsonElement root)
        {
            GetStr(root, "modelPath", out var modelPath);
            GetStr(root, "language", out var language);
            if (string.IsNullOrWhiteSpace(language)) language = "auto";
            if (string.IsNullOrWhiteSpace(modelPath) || !File.Exists(modelPath))
                throw new InvalidOperationException("model-missing: " + (modelPath ?? ""));
            lock (whisperLock)
            {
                if (whisperProcessor != null && whisperModelPath == modelPath && whisperLanguage == language)
                    return new { path = modelPath, language, cached = true };
                if (whisperProcessor != null)
                {
                    try { whisperProcessor.Dispose(); } catch { /* best effort */ }
                    whisperProcessor = null;
                }
                if (whisperFactory != null && whisperModelPath != modelPath)
                {
                    try { whisperFactory.Dispose(); } catch { /* best effort */ }
                    whisperFactory = null;
                }
                if (whisperFactory == null) whisperFactory = WhisperFactory.FromPath(modelPath);
                // "auto" is special-cased inside whisper.cpp → auto-detect.
                whisperProcessor = whisperFactory.CreateBuilder()
                    .WithLanguage(language)
                    .WithThreads(Math.Max(2, Environment.ProcessorCount / 2))
                    .Build();
                whisperModelPath = modelPath;
                whisperLanguage = language;
            }
            return new { path = modelPath, language, cached = false };
        }

        private static object SttTranscribe(JsonElement root)
        {
            GetStr(root, "pcm16Base64", out var b64);
            if (string.IsNullOrWhiteSpace(b64))
                throw new InvalidOperationException("missing pcm16Base64");
            byte[] pcm = Convert.FromBase64String(b64);
            int sampleCount = pcm.Length / 2;
            if (sampleCount == 0) return new { text = "", samples = 0 };
            float[] samples = new float[sampleCount];
            for (int i = 0; i < sampleCount; i++)
                samples[i] = (short)(pcm[2 * i] | (pcm[2 * i + 1] << 8)) / 32768f;

            lock (whisperLock)
            {
                if (whisperProcessor == null)
                    throw new InvalidOperationException("not-loaded");
                var text = new StringBuilder();
                int segments = 0;
                Task.Run(async () =>
                {
                    await foreach (var seg in whisperProcessor.ProcessAsync(samples))
                    {
                        text.Append(seg.Text);
                        segments++;
                    }
                }).GetAwaiter().GetResult();
                return new { text = text.ToString().Trim(), segments, samples = sampleCount };
            }
        }

        private static object DoCapture(JsonElement root)
        {
            GetStr(root, "title", out var title);
            GetStr(root, "privateApp", out var privateApp);

            // Target window: privateApp wins, then explicit title, then primary screen.
            IntPtr hwnd = IntPtr.Zero;
            string winTitle = "";
            string wanted = !string.IsNullOrEmpty(privateApp) ? privateApp : title;
            Rectangle rect;
            if (!string.IsNullOrEmpty(wanted))
            {
                hwnd = FindWindowByTitle(wanted, out winTitle, out rect);
                if (hwnd == IntPtr.Zero)
                {
                    if (!string.IsNullOrEmpty(privateApp))
                    {
                        // Private mode: nothing matching → fully black frame, never other content.
                        return BlackFrame(wanted);
                    }
                    rect = Screen.PrimaryScreen.Bounds;
                }
            }
            else
            {
                rect = Screen.PrimaryScreen.Bounds;
                try
                {
                    var fg = GetForegroundWindow();
                    if (fg != IntPtr.Zero && GetWindowRect(fg, out var r) && r.Width > 0)
                    {
                        rect = new Rectangle(r.Left, r.Top, r.Width, r.Height);
                        winTitle = GetTitle(fg);
                        hwnd = fg;
                    }
                }
                catch { /* fall back to primary screen */ }
            }

            if (rect.Width <= 0 || rect.Height <= 0)
                rect = Screen.PrimaryScreen.Bounds;
            captureOrigin = new Point(rect.Left, rect.Top);
            captureRect = rect; // click/scroll/drag coords are relative to this frame

            using (var bmp = new Bitmap(rect.Width, rect.Height, PixelFormat.Format32bppArgb))
            using (var g = Graphics.FromImage(bmp))
            {
                g.CopyFromScreen(rect.Left, rect.Top, 0, 0, rect.Size, CopyPixelOperation.SourceCopy);
                // Password masking + UIA summary happen on this bitmap before encoding.
                var uia = MaskPasswordsAndSummarize(hwnd, bmp, g);
                string b64;
                int outW, outH;
                EncodeJpeg(bmp, out b64, out outW, out outH);
                return new
                {
                    width = outW,
                    height = outH,
                    jpegBase64 = b64,
                    mimeType = "image/jpeg",
                    title = winTitle,
                    uia,
                    at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                };
            }
        }

        private static object BlackFrame(string title)
        {
            // The black frame carries no screen geometry — clear the capture
            // rect so any click falls back to the primary screen mapping
            // instead of a stale window rect.
            captureRect = Rectangle.Empty;
            using (var bmp = new Bitmap(640, 400))
            using (var g = Graphics.FromImage(bmp))
            {
                g.Clear(Color.Black);
                string b64; int w, h;
                EncodeJpeg(bmp, out b64, out w, out h);
                return new
                {
                    width = w,
                    height = h,
                    jpegBase64 = b64,
                    mimeType = "image/jpeg",
                    title = title,
                    uia = new string[0],
                    at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                };
            }
        }

        private static void EncodeJpeg(Bitmap src, out string b64, out int outW, out int outH)
        {
            const int MaxW = 1600;
            outW = src.Width;
            outH = src.Height;
            Bitmap toEncode = src;
            try
            {
                if (src.Width > MaxW)
                {
                    outW = MaxW;
                    outH = Math.Max(1, (int)(src.Height * (MaxW / (double)src.Width)));
                    toEncode = new Bitmap(outW, outH, PixelFormat.Format24bppRgb);
                    using (var g = Graphics.FromImage(toEncode))
                    {
                        g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                        g.DrawImage(src, 0, 0, outW, outH);
                    }
                }
                var codec = GetJpegCodec();
                var parms = new EncoderParameters(1);
                parms.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 72L);
                using (var ms = new MemoryStream())
                {
                    toEncode.Save(ms, codec, parms);
                    b64 = Convert.ToBase64String(ms.ToArray());
                }
            }
            finally
            {
                if (!object.ReferenceEquals(toEncode, src)) toEncode.Dispose();
            }
        }

        private static ImageCodecInfo GetJpegCodec()
        {
            foreach (var c in ImageCodecInfo.GetImageDecoders())
                if (c.FormatID == ImageFormat.Jpeg.Guid) return c;
            return ImageCodecInfo.GetImageDecoders()[0];
        }

        /// <summary>
        /// Walks the target window's UIA tree: blacks out password fields and
        /// returns a capped summary ("Button 'Send'"). Password *values* are
        /// never read; password field names are replaced with a placeholder.
        /// </summary>
        // UI Automation via COM (CUIAutomation coclass, IDispatch late
        // binding). Deliberately avoids a compile-time UIAutomationClient
        // reference: net8.0-windows does not surface System.Windows.Automation
        // from UseWindowsForms alone, and COM needs no package restore.
        private static dynamic CreateUia()
        {
            var t = Type.GetTypeFromCLSID(new Guid("FF48DBA4-56AE-4FF1-AFA9-08046265A0D3"));
            return Activator.CreateInstance(t);
        }

        private static string[] MaskPasswordsAndSummarize(IntPtr hwnd, Bitmap bmp, Graphics g)
        {
            var lines = new List<string>();
            if (hwnd == IntPtr.Zero) return lines.ToArray();
            try
            {
                dynamic auto = CreateUia();
                dynamic rootEl = auto.ElementFromHandle(hwnd);
                if (rootEl == null) return lines.ToArray();
                dynamic cond = auto.CreateTrueCondition();
                dynamic els = rootEl.FindAll(4 /* TreeScope_Descendants */, cond);
                int count = 0;
                try { count = (int)els.Length; } catch { return lines.ToArray(); }
                int cap = Math.Min(count, 400);
                using (var brush = new SolidBrush(Color.Black))
                {
                    for (int i = 0; i < cap; i++)
                    {
                        dynamic el = null;
                        try { el = els.GetElement(i); } catch { continue; }
                        if (el == null) continue;
                        try
                        {
                            bool isPassword = false;
                            try { isPassword = (bool)el.CurrentIsPassword; } catch { /* unsupported */ }
                            if (isPassword)
                            {
                                try
                                {
                                    dynamic r = el.CurrentBoundingRectangle;
                                    double rx = (double)r.Left, ry = (double)r.Top;
                                    double rw = (double)r.Width, rh = (double)r.Height;
                                    if (rw > 0 && rh > 0 && !double.IsNaN(rx) && !double.IsInfinity(rx))
                                    {
                                        var origin = TopLeftOf(bmp);
                                        int x = (int)Math.Round(rx - origin.X);
                                        int y = (int)Math.Round(ry - origin.Y);
                                        int w = (int)Math.Ceiling(rw);
                                        int h = (int)Math.Ceiling(rh);
                                        var clip = new Rectangle(
                                            Math.Max(0, x), Math.Max(0, y),
                                            Math.Min(w, bmp.Width - Math.Max(0, x)),
                                            Math.Min(h, bmp.Height - Math.Max(0, y)));
                                        if (clip.Width > 0 && clip.Height > 0) g.FillRectangle(brush, clip);
                                    }
                                }
                                catch { /* rect unavailable */ }
                                if (lines.Count < 40) lines.Add("Edit '[password field]'");
                                continue;
                            }
                            if (lines.Count < 40)
                            {
                                string name = null;
                                try { name = (string)el.CurrentName; } catch { }
                                if (!string.IsNullOrWhiteSpace(name))
                                {
                                    name = name.Trim();
                                    if (name.Length > 60) name = name.Substring(0, 60);
                                    string ctype = "";
                                    try { ctype = (string)el.CurrentControlType.ProgrammaticName ?? ""; } catch { }
                                    int dot = ctype.LastIndexOf('.');
                                    if (dot >= 0) ctype = ctype.Substring(dot + 1);
                                    lines.Add((string.IsNullOrEmpty(ctype) ? "Element" : ctype) + " '" + name + "'");
                                }
                            }
                        }
                        catch { /* element vanished mid-walk */ }
                    }
                }
            }
            catch { /* UIA unavailable for this window — screenshot still returns */ }
            return lines.ToArray();
        }

        private static Point TopLeftOf(Bitmap bmp)
        {
            // Bitmap origin is the capture rect's top-left, which the caller
            // copied from screen coordinates; recover via foreground window
            // is unreliable, so track it through a thread-static set in
            // DoCapture. Fallback: primary screen origin (0 size screens
            // are rare in this helper's single-target flow).
            return captureOrigin;
        }

        [ThreadStatic] private static Point captureOrigin;
        [ThreadStatic] private static Rectangle captureRect;

        private static object DoWindows()
        {
            var list = new List<object>();
            var fg = GetForegroundWindow();
            EnumWindows((hwnd, _) =>
            {
                try
                {
                    if (!IsWindowVisible(hwnd)) return true;
                    string title = GetTitle(hwnd);
                    if (string.IsNullOrWhiteSpace(title)) return true;
                    GetWindowRect(hwnd, out var r);
                    if (r.Width <= 0 || r.Height <= 0) return true;
                    list.Add(new
                    {
                        hwnd = hwnd.ToInt64(),
                        title,
                        processName = GetProcessName(hwnd),
                        rect = new { x = r.Left, y = r.Top, w = r.Width, h = r.Height },
                        focused = hwnd == fg,
                    });
                }
                catch { /* skip unreadable window */ }
                return true;
            }, IntPtr.Zero);
            return list;
        }

        /* ---------------- execute ---------------- */

        private static object DoExecute(JsonElement root)
        {
            if (!root.TryGetProperty("action", out var actionEl))
                return new { ok = false, detail = "missing action" };
            bool background = root.TryGetProperty("background", out var bgEl) && bgEl.ValueKind == JsonValueKind.True;
            string kind = actionEl.TryGetProperty("kind", out var kEl) ? kEl.GetString() : "";
            try
            {
                switch (kind)
                {
                    case "observe":
                        return new { ok = true };
                    case "wait":
                        Thread.Sleep(ReadInt(actionEl, "ms", 0));
                        return new { ok = true };
                    case "click":
                        return Click(actionEl, "left", background) ? Ok() : NeedsFocus();
                    case "double_click":
                        if (!Click(actionEl, "left", background)) return NeedsFocus();
                        Thread.Sleep(90);
                        return Click(actionEl, "left", background) ? Ok() : NeedsFocus();
                    case "right_click":
                        return Click(actionEl, "right", background) ? Ok() : NeedsFocus();
                    case "type":
                        if (stopped) return Stopped();
                        TypeText(GetStr2(actionEl, "text"));
                        return Ok();
                    case "key":
                        if (stopped) return Stopped();
                        PressKeys(actionEl);
                        return Ok();
                    case "scroll":
                        if (stopped) return Stopped();
                        ScrollAt(actionEl);
                        return Ok();
                    case "drag":
                        if (stopped) return Stopped();
                        Drag(actionEl);
                        return Ok();
                    case "open_app":
                        return OpenApp(GetStr2(actionEl, "name"));
                    case "focus_window":
                        return FocusWindow(GetStr2(actionEl, "title"));
                    case "launch_url":
                        return OpenApp(GetStr2(actionEl, "url"));
                    case "read_clipboard":
                        return new { ok = true, detail = ReadClipboard() };
                    case "write_clipboard":
                        WriteClipboard(GetStr2(actionEl, "text") ?? "");
                        return Ok();
                    case "say":
                    case "done":
                    case "ask_user":
                        return Ok(); // handled by the renderer agent; nothing to inject
                    default:
                        return new { ok = false, detail = "unknown action kind: " + kind };
                }
            }
            catch (Exception ex)
            {
                return new { ok = false, detail = ex.Message };
            }
        }

        private static object Ok() { return new { ok = true }; }
        private static object Stopped() { return new { ok = false, detail = "stopped (kill switch)" }; }
        private static object NeedsFocus() { return new { ok = false, detail = "needs-focus" }; }

        private static bool Click(JsonElement a, string defaultButton, bool background)
        {
            if (stopped) return false;
            double nx = ReadNum(a, "x", 500);
            double ny = ReadNum(a, "y", 500);
            string button = GetStr2(a, "button") ?? defaultButton;
            var pt = NormToScreen(nx, ny);
            if (background)
            {
                // Background mode: try a pure UIA invoke first — no mouse move,
                // no focus change. Chromium/Electron surfaces often refuse
                // this (→ needs-focus), which the agent escalates with approval.
                if (TryUiaInvoke(pt))
                    return true;
                // Caller (agent) must ask before upgrading to Drive; helper
                // deliberately does NOT fall through to real input here.
                return false;
            }
            MoveAbsolute(pt);
            uint down = button == "right" ? 0x0008u : button == "middle" ? 0x0020u : 0x0002u;
            uint up = button == "right" ? 0x0010u : button == "middle" ? 0x0040u : 0x0004u;
            SendMouseInput(pt, 0, down);
            Thread.Sleep(30);
            SendMouseInput(pt, 0, up);
            return true;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct POINTSTRUCT { public int X; public int Y; }

        private static bool TryUiaInvoke(Point pt)
        {
            try
            {
                dynamic auto = CreateUia();
                dynamic el = auto.ElementFromPoint(new POINTSTRUCT { X = pt.X, Y = pt.Y });
                if (el == null) return false;
                // UIA pattern ids: Invoke=10000, SelectionItem=10010, Toggle=10015.
                var attempts = new[]
                {
                    new { Id = 10000, Method = "Invoke" },
                    new { Id = 10010, Method = "Select" },
                    new { Id = 10015, Method = "Toggle" },
                };
                foreach (var a in attempts)
                {
                    dynamic pattern = null;
                    try { pattern = el.GetCurrentPattern(a.Id); } catch { continue; }
                    if (pattern == null) continue;
                    try
                    {
                        if (a.Method == "Invoke") pattern.Invoke();
                        else if (a.Method == "Select") pattern.Select();
                        else pattern.Toggle();
                        return true;
                    }
                    catch { /* pattern exists but refused — try next */ }
                }
                return false;
            }
            catch { return false; }
        }

        private static void ScrollAt(JsonElement a)
        {
            double nx = ReadNum(a, "x", 500);
            double ny = ReadNum(a, "y", 500);
            double dy = ReadNum(a, "dy", 0);
            var pt = NormToScreen(nx, ny);
            MoveAbsolute(pt);
            // Our schema: dy > 0 scrolls down → wheel delta is negative.
            int delta = (int)Math.Round(-dy);
            delta = Math.Max(-2400, Math.Min(2400, delta));
            SendMouseInput(pt, (uint)delta, 0x0800 /* WHEEL */);
        }

        private static void Drag(JsonElement a)
        {
            var p1 = NormToScreen(ReadNum(a, "x1", 0), ReadNum(a, "y1", 0));
            var p2 = NormToScreen(ReadNum(a, "x2", 0), ReadNum(a, "y2", 0));
            MoveAbsolute(p1);
            SendMouseInput(p1, 0, 0x0002);
            for (int i = 1; i <= 12; i++)
            {
                double f = i / 12.0;
                var p = new Point((int)(p1.X + (p2.X - p1.X) * f), (int)(p1.Y + (p2.Y - p1.Y) * f));
                MoveAbsolute(p);
                Thread.Sleep(12);
                if (stopped) break;
            }
            SendMouseInput(p2, 0, 0x0004);
        }

        private static Point NormToScreen(double nx, double ny)
        {
            // Normalized 0..1000 coordinates refer to the frame the model saw,
            // which is the LAST CAPTURE RECT (a window, or one screen) — not
            // the whole virtual desktop. Mapping onto VirtualScreen misplaced
            // every click on multi-monitor setups and on windows that are not
            // at the desktop origin.
            var rect = captureRect;
            if (rect.Width <= 1 || rect.Height <= 1) rect = Screen.PrimaryScreen.Bounds;
            double cx = Math.Max(0, Math.Min(1000, nx)) / 1000.0;
            double cy = Math.Max(0, Math.Min(1000, ny)) / 1000.0;
            return new Point(
                rect.Left + (int)Math.Round(cx * Math.Max(0, rect.Width - 1)),
                rect.Top + (int)Math.Round(cy * Math.Max(0, rect.Height - 1)));
        }

        private static void MoveAbsolute(Point pt)
        {
            SendMouseInput(pt, 0, 0x8000 /* ABSOLUTE */ | 0x0001 /* MOVE */ | 0x4000 /* VIRTUALDESK */);
        }

        private static void TypeText(string text)
        {
            if (string.IsNullOrEmpty(text)) return;
            foreach (char c in text)
            {
                if (stopped) return;
                if (c == '\n' || c == '\r')
                {
                    SendKey(Vk("return"), true); Thread.Sleep(10); SendKey(Vk("return"), false);
                    continue;
                }
                SendUnicodeChar(c);
                Thread.Sleep(8);
            }
        }

        private static void SendUnicodeChar(char c)
        {
            var inputs = new INPUT[2];
            inputs[0].type = 1; // INPUT_KEYBOARD
            inputs[0].U.ki = new KEYBDINPUT { wVk = 0, wScan = c, dwFlags = 0x0004 /* UNICODE */, time = 0, dwExtraInfo = UIntPtr.Zero };
            inputs[1].type = 1;
            inputs[1].U.ki = new KEYBDINPUT { wVk = 0, wScan = c, dwFlags = 0x0004 | 0x0002 /* UNICODE|KEYUP */, time = 0, dwExtraInfo = UIntPtr.Zero };
            SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
        }

        private static void PressKeys(JsonElement a)
        {
            var keys = new List<string>();
            if (a.TryGetProperty("keys", out var arr) && arr.ValueKind == JsonValueKind.Array)
                foreach (var el in arr.EnumerateArray())
                    if (el.ValueKind == JsonValueKind.String) keys.Add(el.GetString());
            if (keys.Count == 0) return;
            if (keys.Count == 1 && string.Equals(keys[0], "win", StringComparison.OrdinalIgnoreCase))
            {
                // The Win key alone opens/closes Start; SendInput with
                // VK_LWIN down+up works for this.
                SendKey(0x5B, true); Thread.Sleep(40); SendKey(0x5B, false);
                return;
            }
            foreach (var k in keys) SendKey(Vk(k), true);
            Thread.Sleep(35);
            for (int i = keys.Count - 1; i >= 0; i--) SendKey(Vk(keys[i]), false);
        }

        private static void SendKey(ushort vk, bool down)
        {
            var inp = new INPUT[1];
            inp[0].type = 1;
            inp[0].U.ki = new KEYBDINPUT
            {
                wVk = vk,
                wScan = 0,
                dwFlags = down ? 0u : 0x0002u,
                time = 0,
                dwExtraInfo = UIntPtr.Zero,
            };
            SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
        }

        private static ushort Vk(string name)
        {
            if (string.IsNullOrEmpty(name)) return 0;
            string n = name.Trim().ToLowerInvariant();
            switch (n)
            {
                case "ctrl": case "control": return 0x11;
                case "alt": return 0x12;
                case "shift": return 0x10;
                case "win": case "cmd": case "meta": case "super": return 0x5B;
                case "return": case "enter": return 0x0D;
                case "escape": case "esc": return 0x1B;
                case "tab": return 0x09;
                case "space": return 0x20;
                case "backspace": return 0x08;
                case "delete": case "del": return 0x2E;
                case "insert": return 0x2D;
                case "home": return 0x24;
                case "end": return 0x23;
                case "pageup": return 0x21;
                case "pagedown": return 0x22;
                case "left": return 0x25;
                case "up": return 0x26;
                case "right": return 0x27;
                case "down": return 0x28;
                case "capslock": return 0x14;
            }
            if (n.Length == 1)
            {
                char c = n[0];
                if (c >= 'a' && c <= 'z') return (ushort)(0x41 + (c - 'a'));
                if (c >= 'A' && c <= 'Z') return (ushort)c;
                if (c >= '0' && c <= '9') return (ushort)c;
                var scan = VkKeyScan(c);
                if (scan != -1) return (ushort)(scan & 0xFF);
            }
            if (n.Length >= 2 && n[0] == 'f' && int.TryParse(n.Substring(1), out var f) && f >= 1 && f <= 12)
                return (ushort)(0x70 + (f - 1));
            return 0;
        }

        private static object OpenApp(string nameOrUrl)
        {
            if (string.IsNullOrWhiteSpace(nameOrUrl)) return new { ok = false, detail = "empty name" };
            try
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = nameOrUrl,
                    UseShellExecute = true,
                    WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                });
                return Ok();
            }
            catch (Exception ex)
            {
                return new { ok = false, detail = ex.Message };
            }
        }

        private static object FocusWindow(string title)
        {
            if (string.IsNullOrWhiteSpace(title)) return new { ok = false, detail = "empty title" };
            var rect = new Rectangle();
            var hwnd = FindWindowByTitle(title, out _, out rect);
            if (hwnd == IntPtr.Zero) return new { ok = false, detail = "window not found" };
            try
            {
                if (!SetForegroundWindow(hwnd))
                {
                    // Attach-foreground trick for cross-process focus rights.
                    uint foreThread = GetWindowThreadProcessId(GetForegroundWindow(), out _);
                    uint thisThread = GetCurrentThreadId();
                    AttachThreadInput(thisThread, foreThread, true);
                    BringWindowToTop(hwnd);
                    SetForegroundWindow(hwnd);
                    AttachThreadInput(thisThread, foreThread, false);
                }
                return Ok();
            }
            catch (Exception ex) { return new { ok = false, detail = ex.Message }; }
        }

        /* ---------------- clipboard (Win32, no STA needed) ---------------- */

        private const uint CF_UNICODETEXT = 13;
        private const uint GMEM_MOVEABLE = 0x0002;

        private static string ReadClipboard()
        {
            string text = null;
            for (int attempt = 0; attempt < 5 && text == null; attempt++)
            {
                if (!OpenClipboard(IntPtr.Zero)) { Thread.Sleep(60); continue; }
                try
                {
                    var handle = GetClipboardData(CF_UNICODETEXT);
                    if (handle != IntPtr.Zero)
                    {
                        var ptr = GlobalLock(handle);
                        if (ptr != IntPtr.Zero)
                        {
                            try { text = Marshal.PtrToStringUni(ptr); }
                            finally { GlobalUnlock(handle); }
                        }
                    }
                }
                finally { CloseClipboard(); }
            }
            return text ?? "";
        }

        private static void WriteClipboard(string value)
        {
            byte[] bytes = Encoding.Unicode.GetBytes((value ?? "") + "\0");
            for (int attempt = 0; attempt < 5; attempt++)
            {
                if (!OpenClipboard(IntPtr.Zero)) { Thread.Sleep(60); continue; }
                try
                {
                    EmptyClipboard();
                    var handle = GlobalAlloc(GMEM_MOVEABLE, (UIntPtr)bytes.Length);
                    if (handle == IntPtr.Zero) return;
                    var ptr = GlobalLock(handle);
                    if (ptr == IntPtr.Zero) { GlobalFree(handle); return; }
                    try { Marshal.Copy(bytes, 0, ptr, bytes.Length); }
                    finally { GlobalUnlock(handle); }
                    SetClipboardData(CF_UNICODETEXT, handle);
                    return;
                }
                finally { CloseClipboard(); }
            }
        }

        /* ---------------- windows helpers ---------------- */

        private static IntPtr FindWindowByTitle(string wanted, out string foundTitle, out Rectangle rect)
        {
            foundTitle = "";
            rect = new Rectangle();
            IntPtr found = IntPtr.Zero;
            string localTitle = "";
            var localRect = new Rectangle();
            EnumWindows((hwnd, _) =>
            {
                if (found != IntPtr.Zero) return false;
                try
                {
                    if (!IsWindowVisible(hwnd)) return true;
                    string t = GetTitle(hwnd);
                    if (!string.IsNullOrEmpty(t) && t.IndexOf(wanted, StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        found = hwnd;
                        localTitle = t;
                        GetWindowRect(hwnd, out var r);
                        localRect = new Rectangle(r.Left, r.Top, r.Width, r.Height);
                        return false;
                    }
                }
                catch { }
                return true;
            }, IntPtr.Zero);
            foundTitle = localTitle;
            rect = localRect;
            return found;
        }

        private static string GetTitle(IntPtr hwnd)
        {
            int len = GetWindowTextLength(hwnd);
            if (len <= 0) return "";
            var sb = new StringBuilder(len + 1);
            GetWindowText(hwnd, sb, sb.Capacity);
            return sb.ToString();
        }

        private static string GetProcessName(IntPtr hwnd)
        {
            try
            {
                GetWindowThreadProcessId(hwnd, out uint pid);
                using (var p = Process.GetProcessById((int)pid))
                    return p.ProcessName;
            }
            catch { return ""; }
        }

        private static string GetStr2(JsonElement el, string name)
        {
            if (el.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String) return v.GetString();
            return null;
        }

        private static int ReadInt(JsonElement el, string name, int fallback)
        {
            if (el.TryGetProperty(name, out var v) && v.TryGetInt32(out var i)) return i;
            return fallback;
        }

        private static double ReadNum(JsonElement el, string name, double fallback)
        {
            if (el.TryGetProperty(name, out var v) && v.TryGetDouble(out var d)) return d;
            return fallback;
        }

        /* ---------------- Esc×2 hook ---------------- */

        private static void InstallEscHook()
        {
            try
            {
                hookProc = HookCallback;
                using (var cur = Process.GetCurrentProcess())
                using (var mod = cur.MainModule)
                {
                    hookId = SetWindowsHookEx(13 /* WH_KEYBOARD_LL */, hookProc, GetModuleHandle(mod.ModuleName), 0);
                }
            }
            catch { hookId = IntPtr.Zero; }
        }

        private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            try
            {
                if (nCode >= 0 && (wParam == (IntPtr)0x0100 || wParam == (IntPtr)0x0104))
                {
                    int vk = Marshal.ReadInt32(lParam);
                    if (vk == 0x1B) // VK_ESCAPE
                    {
                        long now = Environment.TickCount64;
                        if (lastEscTick != 0 && now - lastEscTick <= 1000)
                        {
                            lastEscTick = 0;
                            EmitKillSwitch();
                        }
                        else
                        {
                            lastEscTick = now;
                        }
                    }
                }
            }
            catch { /* hook must never throw */ }
            return CallNextHookEx(hookId, nCode, wParam, lParam);
        }

        /* ---------------- Win32 ---------------- */

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);
        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool UnhookWindowsHookEx(IntPtr hhk);
        [DllImport("user32.dll")]
        private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
        [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        private static extern IntPtr GetModuleHandle(string lpModuleName);
        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowTextLength(IntPtr hWnd);
        [DllImport("user32.dll")]
        private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);
        [DllImport("user32.dll")]
        private static extern bool BringWindowToTop(IntPtr hWnd);
        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
        [DllImport("user32.dll")]
        private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool OpenClipboard(IntPtr hWndNewOwner);
        [DllImport("user32.dll")]
        private static extern bool CloseClipboard();
        [DllImport("user32.dll")]
        private static extern bool EmptyClipboard();
        [DllImport("user32.dll")]
        private static extern IntPtr GetClipboardData(uint uFormat);
        [DllImport("user32.dll")]
        private static extern IntPtr SetClipboardData(uint uFormat, IntPtr hMem);
        [DllImport("kernel32.dll")]
        private static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);
        [DllImport("kernel32.dll")]
        private static extern IntPtr GlobalFree(IntPtr hMem);
        [DllImport("kernel32.dll")]
        private static extern IntPtr GlobalLock(IntPtr hMem);
        [DllImport("kernel32.dll")]
        private static extern bool GlobalUnlock(IntPtr hMem);
        [DllImport("user32.dll")]
        private static extern short VkKeyScan(char ch);

        [StructLayout(LayoutKind.Sequential)]
        private struct RECT { public int Left; public int Top; public int Right; public int Bottom; public int Width => Right - Left; public int Height => Bottom - Top; }

        [StructLayout(LayoutKind.Sequential)]
        private struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)]
        private struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)]
        private struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }
        [StructLayout(LayoutKind.Explicit)]
        private struct InputUnion
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
            [FieldOffset(0)] public HARDWAREINPUT hi;
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct INPUT { public int type; public InputUnion U; }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

        private static void SendMouseInput(Point pt, uint extraData, uint flags)
        {
            var vs = SystemInformation.VirtualScreen;
            int absX = vs.Width <= 1 ? 0 : (int)Math.Round((pt.X - vs.Left) * 65535.0 / Math.Max(1, vs.Width - 1));
            int absY = vs.Height <= 1 ? 0 : (int)Math.Round((pt.Y - vs.Top) * 65535.0 / Math.Max(1, vs.Height - 1));
            absX = Math.Max(0, Math.Min(65535, absX));
            absY = Math.Max(0, Math.Min(65535, absY));
            uint f = flags;
            if (f != 0x0800 /* WHEEL: position already set by the preceding move */)
                f |= 0x8000 /* ABSOLUTE */ | 0x4000 /* VIRTUALDESK */;
            var inp = new INPUT[1];
            inp[0].type = 0; // INPUT_MOUSE
            inp[0].U.mi = new MOUSEINPUT
            {
                dx = absX,
                dy = absY,
                mouseData = extraData,
                dwFlags = f,
                time = 0,
                dwExtraInfo = UIntPtr.Zero,
            };
            SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
        }
    }
}
