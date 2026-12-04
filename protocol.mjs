const groups = {
  mode: ["M", [0, 1, 2, 3, 4, 5, 6, 7]],
  wave: ["W", [0, 1, 2, 3]],
  duty: ["D", [0, 1, 2]],
  page: ["P", [0, 1, 2, 3]],
  baseband: ["B", [0, 1]],
  externalDemod: ["E", [0, 1]],
};

export function frequencyInfo(hz) {
  if (!Number.isInteger(hz) || hz < 0 || hz > 6226)
    throw new RangeError("请输入 0 到 6226 之间的整数 Hz。");
  const step = Math.floor((hz * 10995116 + 32768) / 65536);
  const actual = step * 100000 / 16777216;
  return { hz, step, actual, display: String(hz).padStart(8, "0") };
}

export function commandFor(group, value) {
  if (group === "reset") return "R\n";
  if (group === "frequency") return "H" + frequencyInfo(value).hz + "\n";
  if (group === "amplitude") {
    if (!Number.isInteger(value) || value < 1 || value > 15)
      throw new RangeError("幅度范围为 0.1 到 1.5 V，步进 0.1 V。");
    return "A" + value + "\n";
  }
  const format = groups[group];
  if (!format || !format[1].includes(value)) throw new RangeError("无效的设置。");
  return format[0] + value + "\n";
}

export function normalizeUuid(input) {
  const clean = input.trim().toLowerCase().replace(/^0x/, "");
  if (/^[a-f0-9]{4}$/.test(clean)) return "0000" + clean + "-0000-1000-8000-00805f9b34fb";
  if (/^[a-f0-9]{8}$/.test(clean)) return clean + "-0000-1000-8000-00805f9b34fb";
  if (/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(clean)) return clean;
  throw new Error("请输入有效的 BLE 服务和特征 UUID。");
}

export function defaults() {
  return { frequency: 977, amplitude: 15, mode: 0, wave: 0, duty: 0, page: 0, baseband: 0, externalDemod: 0 };
}

export function updateSettings(state, group, value) {
  commandFor(group, value);
  if (group === "reset") return defaults();
  const next = { ...state, [group]: value };
  if (group === "wave" && state.mode !== 1) next.mode = 0;
  if (next.mode !== state.mode) {
    next.baseband = 0;
    next.externalDemod = Number(next.mode === 7);
    if (next.mode === 7) next.page = 0;
  }
  if (group === "externalDemod" && state.mode === 7) next.page = value ? 0 : 1;
  if (next.mode !== 2 && next.mode !== 3 && next.page === 3) next.page = 0;
  return next;
}
