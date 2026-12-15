/** The command failed. `details` is merged into the JSON error on stderr. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly details: object = {},
    readonly exitCode: number = 1,
  ) {
    super(message);
  }
}

/** The command line itself is wrong, so nothing was attempted. */
export class UsageError extends CliError {
  constructor(message: string) {
    super(message, { hint: 'run "wb --help"' }, 2);
  }
}
