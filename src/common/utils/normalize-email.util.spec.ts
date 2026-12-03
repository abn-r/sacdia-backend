import {
  normalizeEmail,
  normalizeEmailOrHandleTransform,
  normalizeEmailTransform,
} from './normalize-email.util';

describe('normalizeEmail', () => {
  it('trims and lowercases', () => {
    expect(normalizeEmail('  Director-Club@SACDIA.com \n')).toBe(
      'director-club@sacdia.com',
    );
  });

  it('leaves a canonical email untouched', () => {
    expect(normalizeEmail('a@b.com')).toBe('a@b.com');
  });
});

describe('normalizeEmailTransform', () => {
  it('normalizes strings and passes other values through', () => {
    expect(normalizeEmailTransform({ value: ' A@B.com ' })).toBe('a@b.com');
    expect(normalizeEmailTransform({ value: 42 })).toBe(42);
  });
});

describe('normalizeEmailOrHandleTransform', () => {
  it('lowercases an email but only trims a handle', () => {
    expect(normalizeEmailOrHandleTransform({ value: ' A@B.com ' })).toBe(
      'a@b.com',
    );
    expect(normalizeEmailOrHandleTransform({ value: ' Ana-7KQ4M9TX ' })).toBe(
      'Ana-7KQ4M9TX',
    );
  });
});
