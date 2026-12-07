import { commandFor, defaults, frequencyInfo, normalizeUuid, updateSettings } from "./protocol.mjs";
import { POINTS, interpolateStroke, digitize, drawingFrames } from "./handdraw.mjs";

const byId = (id) => document.getElementById(id);
const connectButton = byId("connect");
const disconnectButton = byId("disconnect");
const commands = [...document.querySelectorAll(".command")];
const choices = [...document.querySelectorAll(".choice")];
const frequency = byId("frequency");
const amplitude = byId("amplitude");
const serviceInput = byId("service");
const characteristicInput = byId("characteristic");
const canvas = byId("waveform");
const labels = {
  mode: { 0: "普通 DDS", 1: "扫频", 2: "AM", 3: "FM", 4: "FSK", 5: "OOK", 6: "BPSK", 7: "外接测量" },
  wave: ["正弦波", "三角波", "锯齿波", "方波", "手绘波形"],
  duty: ["50%", "25%", "75%"],
  page: ["学号", "理论频率", "测量频率", "解调结果"],
  baseband: ["调制波", "恢复基带"],
  externalDemod: ["关闭外部识别", "开启外部识别"],
};
let settings = defaults();
let device = null;
let writable = null;
let connecting = false;
let busy = false;
const drawingPad = byId("handdraw-pad");
const drawing = new Array(POINTS);
let drawingOpen = false, pointerId = null, lastPoint = null, uploaded = null;

function connected() {
  return Boolean(device?.gatt?.connected && writable);
}

function amOrFm() {
  return settings.mode === 2 || settings.mode === 3;
}

function externalMeasurement() {
  return settings.mode === 7;
}

function choiceLabel(group, value) {
  if (group === "page" && externalMeasurement()) {
    if (value === 0) return "信号类型";
    if (value === 1) return "外测频率";
    if (value === 2) return "外测峰峰值";
  }
  return labels[group][value];
}

function refreshConnection(detail) {
  const ready = connected();
  byId("connection-badge").dataset.connected = String(ready);
  byId("connection-text").textContent = ready ? "已连接" : connecting ? "连接中" : "未连接";
  connectButton.disabled = ready || connecting;
  connectButton.textContent = connecting ? "连接中…" : bluetoothIssue() ? "查看连接方法" : "连接蓝牙";
  disconnectButton.hidden = !ready;
  serviceInput.disabled = characteristicInput.disabled = connecting || ready;
  for (const button of commands) {
    const demodOnly = button.dataset.group === "baseband" ||
      (button.dataset.group === "page" && button.dataset.value === "3");
    const measuring = externalMeasurement();
    const externalOnly = button.dataset.group === "externalDemod";
    const typeUnavailable = measuring && !settings.externalDemod &&
      button.dataset.group === "page" && button.dataset.value === "0";
    button.disabled = !ready || busy || typeUnavailable ||
      (externalOnly && !measuring) || (demodOnly && !amOrFm());
  }
  byId("handdraw-send").disabled = !ready || busy || drawing.filter(Number.isFinite).length < 2;
  byId("handdraw-clear").disabled = busy;
  byId("handdraw-toggle").disabled = busy;
  if (detail) byId("connection-detail").textContent = detail;
}

function detached() {
  writable = null;
  refreshConnection("蓝牙已断开。确认板卡已上电，可以重新连接。");
}

function canWrite(characteristic) {
  return characteristic.properties.write || characteristic.properties.writeWithoutResponse;
}

function bluetoothIssue() {
  if (!window.isSecureContext)
    return "请在安卓 Chrome 直接打开 HTTPS 地址，或用 USB 转发打开 http://localhost:8768/。";
  if (!navigator.bluetooth)
    return "当前浏览器未提供 Web Bluetooth。请复制网址，粘贴到独立的安卓 Google Chrome 地址栏。";
  return "";
}

async function connect() {
  if (connecting || connected()) return;
  const issue = bluetoothIssue();
  if (issue) {
    refreshConnection(issue);
    byId("message").textContent = "打开系统设置，允许 Chrome 使用蓝牙或附近设备，再回到网页。";
    return;
  }
  try {
    const serviceId = normalizeUuid(serviceInput.value);
    const characteristicId = normalizeUuid(characteristicInput.value);
    connecting = true;
    refreshConnection("请在浏览器列表中选你的 EGO1 蓝牙模块。");
    const picked = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [serviceId],
    });
    if (device) device.removeEventListener("gattserverdisconnected", detached);
    device = picked;
    device.addEventListener("gattserverdisconnected", detached);
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(serviceId);
    const chosen = await service.getCharacteristic(characteristicId);
    if (!canWrite(chosen)) throw new Error("这个特征不允许写入，请核对 UUID。");
    writable = chosen;
    const name = device.name || "EGO1 蓝牙模块";
    refreshConnection("已连接 " + name + "。板上置于蓝牙档后即可设置。");
    byId("message").textContent = "选择波形、频率或数码管页面。";
  } catch (error) {
    writable = null;
    if (device?.gatt?.connected) device.gatt.disconnect();
    const detail = error.name === "NotFoundError"
      ? "未选中设备或找不到配置的服务。核对板卡电源和 UUID 后重试。"
      : "连接未完成。" + (error.message || "请检查设备与蓝牙服务设置。");
    refreshConnection(detail);
  } finally {
    connecting = false;
    refreshConnection();
  }
}

async function write(text, characteristic = writable) {
  if (!connected() || characteristic !== writable) throw new Error("请先连接蓝牙。");
  const bytes = new TextEncoder().encode(text);
  if (characteristic.properties.write && typeof characteristic.writeValueWithResponse === "function") {
    await characteristic.writeValueWithResponse(bytes);
  } else if (characteristic.properties.writeWithoutResponse && typeof characteristic.writeValueWithoutResponse === "function") {
    await characteristic.writeValueWithoutResponse(bytes);
  } else {
    await characteristic.writeValue(bytes);
  }
}

async function apply(group, value) {
  if (!connected() || busy) return;
  try {
    const line = commandFor(group, value);
    // write 在发起传输前会检查状态。取得 Promise 后锁住按钮，串行发送。
    const target = writable;
    const request = write(line);
    busy = true;
    refreshConnection();
    await request;
    if (writable !== target || !connected()) throw new Error("连接已切换，请重新发送设置。");
    settings = updateSettings(settings, group, value);
    if (group === "wave" || group === "mode" || group === "reset") drawingOpen = false;
    if (group === "reset") {
      frequency.value = String(settings.frequency);
      amplitude.value = (settings.amplitude / 10).toFixed(1);
    }
    render();
    const label = group === "frequency" ? value + " Hz"
      : group === "amplitude" ? (value / 10).toFixed(1) + " V"
      : group === "reset" ? "复位" : choiceLabel(group, value);
    byId("message").textContent = "已通过蓝牙发送 " + label + "。请在板上核对效果。";
    byId("wire-command").textContent = line.trimEnd();
    byId("wire-command").hidden = false;
  } catch (error) {
    byId("message").textContent = "设置发送失败。" + (error.message || "请重新连接。");
  } finally {
    busy = false;
    refreshConnection();
  }
}

function renderHint() {
  if (externalMeasurement()) {
    byId("frequency-hint").textContent = settings.externalDemod
      ? "结果看板载数码管。正弦可切换频率与峰峰值，AM 显示调制度，FM 显示峰值频偏。"
      : "选择外测频率或外测峰峰值，在板载数码管读取结果。";
    return;
  }
  if (settings.mode === 1) {
    byId("frequency-hint").textContent = "扫频按 K=1～200 自动循环，输入的 Hz 会保存供其他模式使用。";
    return;
  }
  if (settings.mode === 4) {
    byId("frequency-hint").textContent = "FSK 固定交替使用 K=40 和 K=80。输入值会保存为其他模式的载波设置。";
    return;
  }
  try {
    const value = frequency.value.trim();
    if (!value) throw new RangeError("请输入目标频率。");
    const plan = frequencyInfo(Number(value));
    byId("frequency-hint").textContent = amOrFm() && (plan.hz < 1000 || plan.hz > 4000)
      ? "AM／FM 载波范围为 1000～4000 Hz。此设定下板上会用 2000 Hz。"
      : "目标 " + plan.hz + " Hz，DDS 理论输出 " + plan.actual.toFixed(3) + " Hz。";
  } catch (error) {
    byId("frequency-hint").textContent = error.message;
  }
}

function plot() {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (width < 2 || height < 2) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.lineWidth = 1;
  ctx.strokeStyle = "#213648";
  ctx.beginPath();
  for (let i = 1; i < 16; i++) { ctx.moveTo(width * i / 16, 0); ctx.lineTo(width * i / 16, height); }
  for (let i = 1; i < 6; i++) { ctx.moveTo(0, height * i / 6); ctx.lineTo(width, height * i / 6); }
  ctx.stroke();

  ctx.lineWidth = 2;
  ctx.strokeStyle = "#69e3cc";
  ctx.beginPath();
  const dc = settings.frequency === 0 && [0, 5, 6].includes(settings.mode);
  for (let x = 0; x <= width; x++) {
    const t = x / width;
    const pulse = t < 0.5;
    const u = settings.mode === 1 ? t * 2 + t * t * 6 : t * 3;
    const phase = u % 1;
    let sample;
    if (dc) sample = 0;
    else if (amOrFm() && settings.baseband) sample = Math.sin(2 * Math.PI * t * 2);
    else if (settings.mode === 2) sample = (2 + Math.sin(2 * Math.PI * t * 2)) / 3 * Math.sin(2 * Math.PI * t * 14);
    else if (settings.mode === 3) sample = Math.sin(2 * Math.PI * t * 10 + 1.5 * Math.sin(2 * Math.PI * t * 2));
    else if (settings.mode === 4) sample = Math.sin(2 * Math.PI * (pulse ? 4 * t : 2 + 8 * (t - 0.5)));
    else if (settings.mode === 5) sample = pulse ? 0 : Math.sin(u * 2 * Math.PI);
    else if (settings.mode === 6) sample = Math.sin(u * 2 * Math.PI) * (pulse ? 1 : -1);
    else if (settings.wave === 4 && uploaded) sample = (uploaded[Math.min(POINTS-1, Math.floor(phase*POINTS))] - 128) / 128;
    else if (settings.wave === 1) sample = 1 - 4 * Math.abs(phase - 0.5);
    else if (settings.wave === 2) sample = 2 * phase - 1;
    else if (settings.wave === 3) sample = phase < [0.5, 0.25, 0.75][settings.duty] ? 1 : -1;
    else sample = Math.sin(u * 2 * Math.PI);
    const y = height * (0.5 - 0.34 * sample * settings.amplitude / 15);
    if (x === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function render() {
  const measuring = externalMeasurement();
  byId("frequency-title").textContent = measuring ? "外接信号测量" : "频率设定";
  byId("sampling-rate").textContent = measuring ? "10 MHz ADC" : "100 kHz 采样率";
  byId("dds-settings").hidden = measuring;
  byId("external-demod-controls").hidden = !measuring;
  byId("waveform-preview").hidden = measuring || drawingOpen;
  byId("handdraw-slot").hidden = measuring;
  byId("handdraw-editor").hidden = !drawingOpen || measuring;
  byId("handdraw-toggle").setAttribute("aria-expanded", String(drawingOpen && !measuring));
  if (drawingOpen && !measuring) renderDrawing();
  const plan = frequencyInfo(settings.frequency);
  const fallbackCarrier = amOrFm() && (plan.hz < 1000 || plan.hz > 4000);
  byId("readback").textContent = settings.mode === 4 ? "0977 / 1953"
    : settings.mode === 1 ? "24–4883" : fallbackCarrier ? "00002000" : plan.display;
  byId("step").textContent = settings.mode === 4 ? "双频" : settings.mode === 1 ? "100 ms／档" : "1 Hz";
  byId("preview-name").textContent = settings.mode <= 1 ? labels.wave[settings.wave] : labels.mode[settings.mode];
  byId("preview-detail").textContent = amOrFm() ? labels.baseband[settings.baseband]
    : settings.mode <= 1 && settings.wave === 3 ? "占空比 " + labels.duty[settings.duty]
    : settings.mode <= 1 ? labels.mode[settings.mode] : "每 20 ms 交替";
  for (const button of choices) {
    const { group, value } = button.dataset;
    button.setAttribute("aria-pressed", String(settings[group] === Number(value)));
    if (group === "page" && value !== "3")
      button.textContent = choiceLabel(group, Number(value));
  }
  renderHint();
  if (!measuring && !drawingOpen) plot();
}

function renderDrawing() {
  const width = drawingPad.clientWidth;
  const height = drawingPad.clientHeight;
  if (!width || !height) return;
  const dpr = window.devicePixelRatio || 1;
  drawingPad.width = Math.round(width*dpr);
  drawingPad.height = Math.round(height*dpr);
  const ctx = drawingPad.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.strokeStyle = "#2a4455";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 1; i < 8; i++) {
    ctx.moveTo(i*width/8, 0);
    ctx.lineTo(i*width/8, height);
  }
  for (let i = 1; i < 4; i++) {
    ctx.moveTo(0, i*height/4);
    ctx.lineTo(width, i*height/4);
  }
  ctx.stroke();
  ctx.strokeStyle = "#69e3cc";
  ctx.lineWidth = 2.5;
  ctx.lineJoin = "round";
  ctx.beginPath();
  let penDown = false;
  for (let i = 0; i < POINTS; i++) {
    if (!Number.isFinite(drawing[i])) { penDown = false; continue; }
    const x = i*width/(POINTS-1);
    const y = (1-drawing[i])*height;
    if (penDown) ctx.lineTo(x,y); else ctx.moveTo(x,y);
    penDown = true;
  }
  ctx.stroke();
}

function drawAt(event) {
  const bounds = drawingPad.getBoundingClientRect();
  const x = Math.max(0, Math.min(1, (event.clientX-bounds.left)/bounds.width));
  const level = 1-Math.max(0, Math.min(1, (event.clientY-bounds.top)/bounds.height));
  const point = { index: Math.round(x*(POINTS-1)), level };
  interpolateStroke(drawing, lastPoint || point, point);
  lastPoint = point;
  renderDrawing();
  refreshConnection();
}

drawingPad.addEventListener("pointerdown", event => {
  if (busy || pointerId !== null || event.button !== 0) return;
  drawingPad.setPointerCapture(event.pointerId);
  pointerId = event.pointerId;
  lastPoint = null;
  drawAt(event);
});
drawingPad.addEventListener("pointermove", event => {
  if (event.pointerId === pointerId && !busy) drawAt(event);
});
function endStroke(event) {
  if (event.pointerId !== pointerId) return;
  pointerId = lastPoint = null;
}
drawingPad.addEventListener("pointerup", endStroke);
drawingPad.addEventListener("pointercancel", endStroke);
drawingPad.addEventListener("lostpointercapture", endStroke);
byId("handdraw-toggle").addEventListener("click", () => {
  drawingOpen = !drawingOpen;
  if (drawingOpen && !uploaded) frequency.value = "1000";
  render();
});
byId("handdraw-clear").addEventListener("click", () => {
  if (busy) return;
  drawing.fill(undefined);
  renderDrawing();
  refreshConnection();
});

byId("handdraw-send").addEventListener("click", async () => {
  if (!connected() || busy || !frequency.reportValidity() || !amplitude.reportValidity()) return;
  const status = byId("handdraw-status");
  let samples;
  try { samples = digitize(drawing); }
  catch (error) { status.textContent = error.message; return; }
  const target = writable;
  const hz = Number(frequency.value);
  const level = Math.round(Number(amplitude.value) * 10);
  busy = true;
  refreshConnection();
  try {
    await write(commandFor("frequency", hz), target);
    await write(commandFor("amplitude", level), target);
    const frames = drawingFrames(samples);
    for (let i = 0; i < frames.length; i++) {
      await write(frames[i], target);
      status.textContent = "发送中 " + (i+1) + " / " + frames.length;
      // BLE 写成功后，留时间让板载模块把数据按 9600 bit/s 转给 FPGA。
      await new Promise(resolve => setTimeout(resolve, 24));
    }
    if (writable !== target || !connected()) throw new Error("蓝牙连接已断开。");
    uploaded = samples;
    settings = { ...settings, mode: 0, wave: 4, frequency: hz, amplitude: level, page: 1,
                 baseband: 0, externalDemod: 0 };
    render();
    status.textContent = "已发送 " + hz + " Hz 手绘波形，请在 J2 核对回放。";
  } catch (error) {
    status.textContent = "发送中断。" + (error.message || "重新连接后再发送。");
  } finally {
    busy = false;
    refreshConnection();
  }
});
window.addEventListener("resize", () => { if (drawingOpen) renderDrawing(); });
connectButton.addEventListener("click", connect);
disconnectButton.addEventListener("click", () => device?.gatt?.disconnect());
for (const button of choices) {
  button.addEventListener("click", () => apply(button.dataset.group, Number(button.dataset.value)));
}
byId("reset").addEventListener("click", () => apply("reset"));
frequency.addEventListener("input", renderHint);
byId("frequency-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (frequency.reportValidity()) apply("frequency", Number(frequency.value));
});
byId("amplitude-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (amplitude.reportValidity()) apply("amplitude", Math.round(Number(amplitude.value) * 10));
});
if (typeof ResizeObserver !== "undefined") new ResizeObserver(plot).observe(canvas);
else window.addEventListener("resize", plot);
refreshConnection(bluetoothIssue());
render();
