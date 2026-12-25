/**
 * The work was handed to a store that goes on with it by itself, and it is not
 * done yet. Nothing failed: whoever asked asks again later, however long it
 * takes. A store whose work keeps failing reports that error instead.
 */
export class WorkInProgressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkInProgressError';
  }
}
