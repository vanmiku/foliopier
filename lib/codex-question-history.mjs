// Read the original question and its replies, newest page first.
export async function readQuestionItems(request, threadId, callId, turnId) {
  const items = [];
  let cursor;
  for (let page = 0; page < 5; page++) {
    const result = await request('thread/items/list', {
      threadId, limit: 100, sortDirection: 'desc',
      ...(turnId ? { turnId } : {}),
      ...(cursor ? { cursor } : {}),
    });
    if (!Array.isArray(result?.data)) return null;
    for (const row of result.data) {
      if (turnId && row.turnId !== turnId) continue;
      const item = row.item;
      if (item?.type === 'userMessage') items.push(item);
      if (item?.type === 'agentMessage' && item.id === callId) {
        items.push(item);
        return items.reverse();
      }
    }
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return null;
}
