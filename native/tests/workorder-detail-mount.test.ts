import assert from 'node:assert/strict';
import test from 'node:test';
import { lifecycleHarness, nodes } from './helpers/lifecycleHarness';
import * as model from '../src/workorders/model';
import * as permissions from '../../src/utils/permissions';

test('work order details mount on first expansion and survive an animated close', () => {
  const icons = new Proxy({}, { get: (_, icon) => String(icon) });
  const h = lifecycleHarness('workorders/WorkOrdersFeed.tsx', () => ({
    '../media/DeleteFeedback': { DeleteFeedback: 'DeleteFeedback', DeleteConfirmation: 'DeleteConfirmation' },
    './TranslationComposer': { TranslationComposer: 'TranslationComposer' },
    '../notifications/InboxPushProvider': { useInboxPush: () => ({read() {}, consume() {}}) },
    '../time/relativePostedTime': { relativePostedTime: () => 'Just requested' },
    '../time/useMinuteNow': { useMinuteNow: () => 0 },
    '../components/PrivateImage': { PrivateImage: 'Image' },
    '../keyboard/KeyboardScrollView': { ScrollView: 'Scroll', TextInput: 'Input' },
    '../shell/TownLoopShell': { usePresentation: () => ({dark: false}) },
    'react-native': { ActivityIndicator: 'Spinner', RefreshControl: 'Refresh', Pressable: 'Pressable', View: 'View' },
    'react-native-safe-area-context': { SafeAreaView: 'SafeArea' },
    'expo-linear-gradient': { LinearGradient: 'Gradient' }, 'lucide-react-native': icons,
    '../../../src/utils/permissions': permissions,
    '../news/ui': { Action:'Action', Copy:'Copy', ErrorNotice:'Error', useNewsStyles: () => ({}), useNewsFonts() {} },
    '../components/Collapsible': { Collapsible:'Collapsible' },
    '../components/MarketplaceGallery': { MarketplaceGallery:'Gallery' },
    '../components/media': {}, './model': model, './translator': {}, './Ticket': { Ticket:'Ticket' },
  }));
  const order = model.readWorkOrder('fixture', {title:'Replace latch', description:'Kitchen window', userId:'crew', photos:['https://example.invalid/photo']});
  const user = {id:'crew', approved:true, role:'crew'};
  const tree = h.render(h.exports.WorkOrdersFeed, { orders:[order], user, removals:new Map() });
  const card = nodes(tree).find(n => n.props?.order === order);
  assert.equal(typeof card?.type, 'function');
  h.dispose();
  h.slots.length = 0;

  const body = (expanded: boolean) => nodes(h.render(card.type, {...card.props, expanded})).find(n => n.type === 'Collapsible');
  assert.equal(body(false), undefined, 'A never-opened row should create no animated detail subtree');
  const opened = body(true);
  assert.equal(opened?.props.open, true);
  const note = (root: unknown) => nodes(root).find(n => n.props?.accessibilityLabel === 'Resolution Note / Description *');
  note(opened).props.onChangeText('Draft repair note');
  assert.equal(body(false)?.props.open, false, 'Closing must preserve the mounted editor and its exit animation');
  assert.equal(note(body(true)).props.value, 'Draft repair note');
  h.dispose();
});
