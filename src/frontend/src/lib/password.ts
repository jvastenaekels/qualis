/** The server's hash reads 72 bytes and refuses more; an accented letter takes two. */
export const isPasswordTooLong = (password: string): boolean =>
    new TextEncoder().encode(password).length > 72;
