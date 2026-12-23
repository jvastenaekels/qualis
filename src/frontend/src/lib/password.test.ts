import { describe, expect, it } from 'vitest';
import { isPasswordTooLong } from './password';

describe('isPasswordTooLong', () => {
    it('counts bytes, as the server does, not characters', () => {
        expect(isPasswordTooLong('a'.repeat(72))).toBe(false);
        expect(isPasswordTooLong('a'.repeat(73))).toBe(true);
        expect(isPasswordTooLong('é'.repeat(36))).toBe(false);
        expect(isPasswordTooLong('é'.repeat(37))).toBe(true);
    });
});
