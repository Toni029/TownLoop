import { usePushDocument } from '../notifications/usePushDocument';
import { useQueuePositions } from './useQueuePositions';
import { useCallback, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useRecordRemoval } from '../media/useRecordRemoval';
import { useResident } from '../lib/resident';
import { useLiveCollection } from '../lib/liveCollection';
import { Copy, Action, NewsDialog } from '../news/ui';
import { WorkOrdersFeed, type OrderAction } from './WorkOrdersFeed';
import { RequestEditor } from './RequestEditor';
import { readWorkOrder, type WorkOrder } from './model';
import { changeWorkOrder } from './actions';

export default function WorkOrdersScreen() {
  const user = useResident();
  const live = useLiveCollection('work_orders', readWorkOrder);
  const { entries: removals, start: startRemoval } = useRecordRemoval(String(user?.id || ''));
  const pushed = usePushDocument(['workorders']);
  const orders = useMemo(() => {
    const items = pushed?.category === 'workorders' && !live.items.some(order => order.id === pushed.id)
      ? [...live.items, readWorkOrder(pushed.id, pushed.data)]
      : live.items;
    return items.filter(order => removals.get(`work_orders:${order.id}`)?.state !== 'removed');
  }, [live.items, pushed, removals]);
  const queuePositions = useQueuePositions(orders, user);
  const [editing, setEditing] = useState<WorkOrder | null>(null);
  const [create, setCreate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const act = useCallback(async (id: string, action: OrderAction, text = '', photo = '') => {
    if (action === 'delete') {
      void startRemoval('work_orders', id);
      return false;
    }
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await changeWorkOrder(id, action, text, photo);
      return true;
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to update work order.');
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, [startRemoval]);
  return <View style={{flex:1}}>
    <WorkOrdersFeed queuePositions={queuePositions} orders={orders} user={user} loading={live.loading}
      error={live.error} retry={live.retry} refreshing={live.refreshing} onRefresh={live.refresh}
      busy={busy} removals={removals} onEdit={setEditing} onCreate={() => setCreate(true)} onAction={act} />
    {create && <RequestEditor onClose={() => setCreate(false)} />}
    {editing && <RequestEditor key={String(editing.id)} order={editing} onClose={() => setEditing(null)} />}
    {!!error && <NewsDialog title="Work Orders" onClose={() => setError('')}>
      <Copy>{error}</Copy><Action label="OK" onPress={() => setError('')}/>
    </NewsDialog>}
  </View>;
}
