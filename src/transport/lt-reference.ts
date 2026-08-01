export interface Equation {
  id: number;
  sourceIndexes: number[];
}

export interface LtRecovery {
  recovered: boolean;
  solved: number;
  sourceBlockCount: number;
}

export class LtReferenceCollector {
  private readonly equations = new Map<number, Equation>();
  private readonly solvedBlocks = new Set<number>();

  public constructor(private readonly sourceBlockCount: number) {}

  public add(equation: Equation): boolean {
    if (this.equations.has(equation.id)) return false;
    const indexes = [...new Set(equation.sourceIndexes)].filter(
      (index) => index >= 0 && index < this.sourceBlockCount,
    );
    if (indexes.length === 0) return false;
    this.equations.set(equation.id, { id: equation.id, sourceIndexes: indexes });
    this.peel();
    return true;
  }

  public getRecovery(): LtRecovery {
    return {
      recovered: this.solvedBlocks.size === this.sourceBlockCount,
      solved: this.solvedBlocks.size,
      sourceBlockCount: this.sourceBlockCount,
    };
  }

  public get uniqueEquationCount(): number {
    return this.equations.size;
  }

  private peel(): void {
    let changed = true;
    while (changed) {
      changed = false;
      for (const equation of this.equations.values()) {
        const remaining = equation.sourceIndexes.filter(
          (index) => !this.solvedBlocks.has(index),
        );
        const [last] = remaining;
        if (remaining.length === 1 && last !== undefined) {
          this.solvedBlocks.add(last);
          changed = true;
        }
      }
    }
  }
}

export function makeReferenceEquation(
  id: number,
  sourceBlockCount: number,
  random: () => number,
): Equation {
  const degree = Math.max(1, Math.min(sourceBlockCount, 1 + Math.floor(random() * 3)));
  const indexes = new Set<number>();
  while (indexes.size < degree) indexes.add(Math.floor(random() * sourceBlockCount));
  return { id, sourceIndexes: [...indexes] };
}
