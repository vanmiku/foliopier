// What one HTTP request has already looked at. A page asks for the same small file (settings, one item's replies) dozens of
// times while it is drawn; inside one request the second look can use the first. Nothing outlives the request, so a write by
// another process is seen by the next request, and a write by this process (writes call forget()) by the very next look.
import { AsyncLocalStorage } from 'node:async_hooks';

const scope = new AsyncLocalStorage();
const open = new Set(); // the stores of the requests running now
export function inRequest(fn) {
  const store = new Map();
  open.add(store);
  return scope.run(store, () => {
    const result = fn();
    // the store is released when the request's work is done (fn returns a promise for the async handlers)
    Promise.resolve(result).then(
      () => open.delete(store),
      () => open.delete(store)
    );
    return result;
  });
}
export const looked = () => scope.getStore();
// this process just wrote something: whatever the running requests have looked at may be out of date
export function forget() {
  for (const store of open) store.clear();
}
