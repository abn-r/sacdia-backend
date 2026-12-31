import {
  summarizeHonorRequirements,
  type HonorRequirementNode,
} from './honor-requirement-progress';

const node = (
  requirement_id: number,
  parent_id: number | null = null,
  choice_min: number | null = null,
): HonorRequirementNode => ({
  requirement_id,
  parent_id,
  is_choice_group: choice_min !== null,
  choice_min,
});

// Requirement 4 asks for 3 of its 5 sub-items; 5 comes after it. Rows arrive
// by requirement_number, where the sub-items (4001...) sort after 5.
const literacy = [
  node(4, null, 3),
  node(5),
  node(41, 4),
  node(42, 4),
  node(43, 4),
  node(44, 4),
  node(45, 4),
];

describe('summarizeHonorRequirements', () => {
  it('places the sub-items right after their parent', () => {
    const { ordered } = summarizeHonorRequirements(literacy, new Set());
    expect(ordered.map((row) => row.requirement_id)).toEqual([
      4, 41, 42, 43, 44, 45, 5,
    ]);
  });

  it('does not ask for more sub-items than the group requires', () => {
    const progress = summarizeHonorRequirements(
      literacy,
      new Set([5, 41, 42, 43, 44]),
    );
    expect(progress.total).toBe(4);
    expect(progress.completed).toBe(4);
    expect([...progress.optionalIds]).toEqual([45]);
    expect(progress.satisfiedIds.has(4)).toBe(true);
  });

  it('counts what an incomplete group still needs', () => {
    const progress = summarizeHonorRequirements(literacy, new Set([4, 5, 41]));
    expect(progress.total).toBe(4);
    expect(progress.completed).toBe(2);
    expect(progress.optionalIds.size).toBe(0);
    // Its own row is ticked, but the group is not done.
    expect(progress.satisfiedIds.has(4)).toBe(false);
  });

  it('needs every sub-item of a plain requirement', () => {
    const progress = summarizeHonorRequirements(
      [node(1), node(11, 1), node(12, 1)],
      new Set([1, 11]),
    );
    expect(progress.total).toBe(2);
    expect(progress.completed).toBe(1);
    expect(progress.satisfiedIds.has(1)).toBe(false);
  });

  it('treats a choice group without sub-items as a plain requirement', () => {
    const progress = summarizeHonorRequirements(
      [node(1, null, 3)],
      new Set([1]),
    );
    expect(progress).toMatchObject({ total: 1, completed: 1 });
  });

  it('keeps a sub-item whose parent is no longer active', () => {
    const progress = summarizeHonorRequirements([node(11, 1)], new Set());
    expect(progress.ordered).toHaveLength(1);
    expect(progress.total).toBe(1);
  });
});
