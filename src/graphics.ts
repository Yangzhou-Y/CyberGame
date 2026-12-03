type GpuReadings = {
  controllers: {Name: string; DriverVersion: string}[];
  memory: {Name: string; DedicatedUsage: number; SharedUsage: number}[] | null;
  peak: {Name: string; Load: number} | null;
};

export function parseGpu(value: string): GpuReadings | undefined {
  try {
    const readings = JSON.parse(value) as GpuReadings;
    return Array.isArray(readings.controllers) ? readings : undefined;
  } catch { return undefined; }
}

export function parseNvidia(value: string) {
  return value.split(/\r?\n/).flatMap(row=>{
    const fields = row.split(',').map(field=>field.trim());
    if (fields.length<6) return [];
    const [temperature,clock,usage,used,total] = fields.splice(-5).map(field=>/^\d+$/.test(field) ? Number(field) : null);
    return [{name:fields.join(', ').replace(/^"|"$/g,''),temperature,clock,usage,used,total}];
  });
}
