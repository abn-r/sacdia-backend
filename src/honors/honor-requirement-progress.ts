export type HonorRequirementNode = {
  requirement_id: number;
  parent_id: number | null;
  is_choice_group: boolean;
  choice_min: number | null;
};

export type HonorRequirementProgress<T> = {
  /** Same rows, each parent followed by its sub-items. */
  ordered: T[];
  /** Points the honor asks for: a "choose 3 of 5" group counts as 3. */
  total: number;
  completed: number;
  /** A group is satisfied by its sub-items, not by its own row. */
  satisfiedIds: Set<number>;
  /** Not done and not needed: the "choose N" group already has its N. */
  optionalIds: Set<number>;
};

type NodeResult = { total: number; completed: number; satisfied: boolean };

/**
 * Progress of a member over the requirements of one honor. Follows the rules
 * of `evaluateRequirementNode` (honor-validation-workflow), so what a
 * reviewer reads as missing is what the submission would be rejected for.
 * [rows] must come ordered by requirement_number.
 */
export function summarizeHonorRequirements<T extends HonorRequirementNode>(
  rows: T[],
  completedIds: ReadonlySet<number>,
): HonorRequirementProgress<T> {
  const ids = new Set(rows.map((row) => row.requirement_id));
  const childrenByParent = new Map<number, T[]>();
  const roots: T[] = [];
  for (const row of rows) {
    // A sub-item whose parent is inactive still has to be shown.
    if (row.parent_id === null || !ids.has(row.parent_id)) {
      roots.push(row);
      continue;
    }
    const siblings = childrenByParent.get(row.parent_id) ?? [];
    siblings.push(row);
    childrenByParent.set(row.parent_id, siblings);
  }

  const ordered: T[] = [];
  const satisfiedIds = new Set<number>();
  const optionalIds = new Set<number>();

  const markOptional = (row: T) => {
    if (!satisfiedIds.has(row.requirement_id)) {
      optionalIds.add(row.requirement_id);
    }
    (childrenByParent.get(row.requirement_id) ?? []).forEach(markOptional);
  };

  const visit = (row: T): NodeResult => {
    ordered.push(row);
    const children = childrenByParent.get(row.requirement_id) ?? [];
    if (children.length === 0) {
      const satisfied = completedIds.has(row.requirement_id);
      if (satisfied) satisfiedIds.add(row.requirement_id);
      return { total: 1, completed: satisfied ? 1 : 0, satisfied };
    }

    const results = children.map((child) => ({ child, ...visit(child) }));
    let counted = results;
    let satisfied = results.every((result) => result.satisfied);
    if (row.is_choice_group) {
      const minimum = Math.max(row.choice_min ?? 1, 0);
      satisfied =
        results.filter((result) => result.satisfied).length >= minimum;
      counted = [...results]
        .sort(
          (a, b) =>
            Number(b.satisfied) - Number(a.satisfied) ||
            b.completed / b.total - a.completed / a.total,
        )
        .slice(0, minimum);
      if (satisfied) {
        results
          .filter((result) => !result.satisfied)
          .forEach((result) => markOptional(result.child));
      }
    }
    if (satisfied) satisfiedIds.add(row.requirement_id);
    return {
      total: counted.reduce((sum, result) => sum + result.total, 0),
      completed: counted.reduce((sum, result) => sum + result.completed, 0),
      satisfied,
    };
  };

  const results = roots.map(visit);
  return {
    ordered,
    total: results.reduce((sum, result) => sum + result.total, 0),
    completed: results.reduce((sum, result) => sum + result.completed, 0),
    satisfiedIds,
    optionalIds,
  };
}
