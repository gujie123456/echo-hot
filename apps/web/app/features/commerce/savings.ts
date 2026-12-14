export type SavingsInputs = {
  tasks: string; before: string; after: string; hourly: string; fee: string;
};

// Quantities are whole tasks. Minutes, the hourly rate and the fee accept two decimal places.
function scaled(value: string, whole: boolean): bigint | null {
  const text = value.trim();
  if (whole) return /^\d+$/.test(text) ? BigInt(text) : null;
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)) return null;
  const [units, fraction = ""] = text.split(".");
  return BigInt(units || "0") * 100n + BigInt(fraction.padEnd(2, "0"));
}

export function validAmount(field: keyof SavingsInputs, value: string) {
  return scaled(value, field === "tasks") !== null;
}

export function estimateSavings(inputs: SavingsInputs) {
  const tasks = scaled(inputs.tasks, true);
  const before = scaled(inputs.before, false), after = scaled(inputs.after, false);
  const hourly = scaled(inputs.hourly, false), fee = scaled(inputs.fee, false);
  if (tasks === null || before === null || after === null || hourly === null || fee === null) return null;

  // (hundredths of a minute × cents per hour) / 6000 gives cents per task.
  // Work in integers so an exact break-even such as 0.30 / 0.10 never rounds up a task.
  const unitSaving = (before - after) * hourly;
  const fixedCost = fee * 6000n;
  const net = tasks * unitSaving - fixedCost;
  const netCents = net >= 0n ? (net + 3000n) / 6000n : -((-net + 3000n) / 6000n);
  let breakEven: bigint | null = null;
  if (unitSaving > 0n) breakEven = (fixedCost + unitSaving - 1n) / unitSaving;
  else if (unitSaving === 0n && fee === 0n) breakEven = 0n;
  return { netCents, breakEven };
}
