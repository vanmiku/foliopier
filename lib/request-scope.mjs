// What one HTTP request has already looked at. A page asks for the same small file (settings, one item's replies) dozens of
// times while it is drawn; inside one request the second look can use the first. Nothing outlives the request, so a write by
// another process is seen by the next request, and a write by this process (writes call forget()) by the very next look.
import { AsyncLocalStorage } from 'node:async_hooks';

const scope = new AsyncLocalStorage();
const open = new Set(); // the stores of the requests running now
export function inRequest(fn) {
  const store = { map: new Map(), done: false };
  open.add(store);
  const finish = () => {
    // callbacks started inside the request outlive it (timers, awaited work): from here on they see no memo at all
    store.done = true;
    store.map.clear();
    open.delete(store);
  };
  return scope.run(store, () => {
    let result;
    try {
      result = fn();
    } catch (e) {
      finish();
      throw e;
    }
    Promise.resolve(result).then(finish, finish);
    return result;
  });
}
// the memo of the request this code runs for, or undefined (outside a request, or after it has finished)
export const looked = () => {
  const store = scope.getStore();
  return store && !store.done ? store.map : undefined;
};
// this process just wrote something: whatever the running requests have looked at may be out of date
export function forget() {
  for (const store of open) store.map.clear();
}
