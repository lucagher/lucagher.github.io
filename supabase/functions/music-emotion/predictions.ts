const columns = ['row_id', 'valence_hat', 'arousal_hat'];
const rowIdPattern = /^[a-z\d_-]{1,100}$/i;
const decimalPattern = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i;

export const maxCsvBytes = 256 * 1024;

type Prediction = {
  row_id: string;
  valence_hat: number;
  arousal_hat: number;
};

function parseCells(line: string): string[] {
  return line.split(',').map((cell) => {
    const value = cell.trim();
    return value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
  });
}

function rating(value: string, lineNumber: number): number {
  const number = Number(value);
  if (!decimalPattern.test(value) || !Number.isFinite(number) || number < -1 || number > 1) {
    throw new Error(`Line ${lineNumber}: predictions must be numbers between −1 and 1.`);
  }
  return number;
}

export function parsePredictions(csv: string): Prediction[] {
  const [firstLine, ...lines] = csv.replace(/^\uFEFF/, '').trimEnd().split(/\r\n|\n|\r/);
  const header = parseCells(firstLine);
  if (header.length !== columns.length || !columns.every((column) => header.includes(column))) {
    throw new Error('Use exactly these CSV columns: row_id, valence_hat, arousal_hat.');
  }
  if (lines.length === 0) {
    throw new Error('The CSV must contain predictions.');
  }

  const indexes = columns.map((column) => header.indexOf(column));
  const seen = new Set<string>();

  return lines.map((line, index) => {
    const cells = parseCells(line);
    const lineNumber = index + 2;
    if (cells.length !== columns.length) {
      throw new Error(`Line ${lineNumber}: expected three CSV cells.`);
    }
    const [rowId, valence, arousal] = indexes.map((position) => cells[position]);
    if (!rowIdPattern.test(rowId)) {
      throw new Error(`Line ${lineNumber}: invalid row_id.`);
    }
    if (seen.has(rowId)) {
      throw new Error(`Line ${lineNumber}: duplicate row_id.`);
    }
    seen.add(rowId);

    return { row_id: rowId, valence_hat: rating(valence, lineNumber), arousal_hat: rating(arousal, lineNumber) };
  });
}
