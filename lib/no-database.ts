/** The server's word for an account that has no database in the cloud yet, if none is to be made. */
export const NO_DATABASE_CODE = "no_database";

/** Nobody has sent anything for the account so far, so there is nothing to fetch or to clear. */
export class NoDatabaseYetError extends Error {
  readonly name = "NoDatabaseYetError";

  constructor() {
    super("There is nothing in the cloud yet.");
  }
}
