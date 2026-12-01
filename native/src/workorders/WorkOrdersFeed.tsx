import { DeleteConfirmation, DeleteFeedback } from "../media/DeleteFeedback";
import type { RemovalEntry } from "../media/removalQueue";
import {TranslationComposer} from './TranslationComposer';
import {useInboxPush} from '../notifications/InboxPushProvider';
import {relativePostedTime} from '../time/relativePostedTime';
import {useMinuteNow} from '../time/useMinuteNow';
import { PrivateImage } from '../components/PrivateImage';
import type { ImagePickerAsset } from "expo-image-picker";
import { ScrollView,TextInput } from '../keyboard/KeyboardScrollView';
import { usePresentation } from "../shell/TownLoopShell";
import { useEffect, useRef, useState, useMemo, useCallback, memo } from "react";
import {
  ActivityIndicator,
  RefreshControl,
  Pressable,

  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import {
  Plus,
  Wrench,
  ChevronDown,
  Languages,
  Trash2,
  Pencil,
  Camera,
  CheckCircle2,
  RotateCcw,
} from "lucide-react-native";
import type { UserProfile } from "../../../src/types";
import {
  canCreateWorkOrder,
  canTranslateWorkOrder,
  canViewWorkOrder,
  canViewAllWorkOrders,
  canDeleteWorkOrder,
  isWorkOrderCreator,
  isCrew,
  isAdmin,
  isVip,
} from "../../../src/utils/permissions";
import {
  Action,
  Copy,
  ErrorNotice,
  useNewsStyles,
  useNewsFonts,
} from "../news/ui";
import { Collapsible } from "../components/Collapsible";
import { MarketplaceGallery } from "../components/MarketplaceGallery";
import { pickAndUpload } from "../components/media";
import { pendingQueuePositions, sortWorkOrders, editableResolution, canEditRequest, isResolutionComment, type WorkOrder } from "./model";
import { translateWorkOrder, type TranslatedContent } from "./translator";
import { Ticket } from "./Ticket";
export type OrderAction = "delete" | "reopen" | "complete" | "note" | "deleteComment";
export function WorkOrdersFeed({
  orders,
  user,
  loading,
  error,
  retry,
  refreshing,
  onRefresh,
  busy,
  removals,
  onCreate,
  onEdit,
  onAction,
  queuePositions,
}: {
  orders: WorkOrder[];
  queuePositions?: ReadonlyMap<string, number>;
  user: UserProfile | null;
  loading: boolean;
  error: string;
  retry: () => void;
  refreshing: boolean;
  onRefresh: () => Promise<void>;
  busy: boolean;
  removals: ReadonlyMap<string, RemovalEntry>;
  onCreate: () => void;
  onEdit: (order: WorkOrder) => void;
  onAction: (
    id: string,
    action: OrderAction,
    text?: string,
    photo?: string,
  ) => Promise<boolean>;
}) {
  const now = useMinuteNow(orders.some(order => order.status !== "Done"));
  const dark = !!usePresentation()?.dark;
  const s = useNewsStyles();
  useNewsFonts();
  const [expanded, setExpanded] = useState<string | null>(null);
  const visible = useMemo(() => sortWorkOrders(orders.filter(o => canViewWorkOrder(o, user))), [orders, user]);
  const positions = useMemo(() => canViewAllWorkOrders(user)
    ? pendingQueuePositions(orders) : new Map(queuePositions), [orders, user, queuePositions]);
  const push=useInboxPush();
  useEffect(()=>{const target=push.target;if(target?.category!=='workorders'||!visible.some(o=>o.id===target.conversationId))return;
    setExpanded(target.conversationId);push.read('workorders',target.conversationId);push.consume();
  },[push.target,push.read,push.consume,visible]);
  useEffect(()=>{if(expanded)push.read('workorders',expanded);},[expanded,orders,push.read]);
  const toggleOrder = useCallback((id: string) => setExpanded(value => value === id ? null : id), []);
  const all = canViewAllWorkOrders(user);
  const mode = isCrew(user)
    ? "Crew Maintenance Mode"
    : isAdmin(user)
      ? "Admin Queue Oversight"
      : isVip(user)
        ? "VIP Access"
        : "My Requests";
  return (
    <SafeAreaView
      edges={["left", "right"]}
      style={{ flex: 1, backgroundColor: "transparent" }}
    >
      <ScrollView
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor="#047857" colors={["#047857"]} progressBackgroundColor={dark ? "#1e293b" : "#fff"} />}
        extraKeyboardSpace
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          padding: 20,
          paddingTop: 16,
          gap: 16,
          paddingBottom: 128,
        }}
      >
        <View style={{ gap: 4 }}>
          <View style={s.row}>
            <Copy
              accessibilityRole="header"
              weight="serif"
              style={{ fontSize: 20, lineHeight: 27 }}
            >
              Work Orders
            </Copy>
            <View
              style={{
                backgroundColor: isCrew(user)
                  ? dark
                    ? "#172554cc"
                    : "#dbeafe"
                  : isAdmin(user)
                    ? dark
                      ? "#451a03cc"
                      : "#fef3c7"
                    : isVip(user)
                      ? dark
                        ? "#3b0764cc"
                        : "#f3e8ff"
                      : dark
                        ? "#022c22cc"
                        : "#d1fae5",
                paddingHorizontal: 8,
                paddingVertical: 2,
                borderWidth: 1,
                borderColor: isCrew(user)
                  ? "#93c5fd"
                  : isAdmin(user)
                    ? "#fcd34d"
                    : isVip(user)
                      ? "#d8b4fe"
                      : "#6ee7b7",
                borderRadius: 20,
              }}
            >
              <Copy
                weight="extra"
                style={{
                  fontSize: 10,
                  lineHeight: 15,
                  textTransform: "uppercase",
                  letterSpacing: 0.5,
                  color: isCrew(user)
                    ? dark
                      ? "#bfdbfe"
                      : "#1e3a8a"
                    : isAdmin(user)
                      ? dark
                        ? "#fde68a"
                        : "#78350f"
                      : isVip(user)
                        ? dark
                          ? "#e9d5ff"
                          : "#581c87"
                        : dark
                          ? "#a7f3d0"
                          : "#065f46",
                }}
              >
                {mode}
              </Copy>
            </View>
          </View>
          <Copy style={{ color: "#64748b", lineHeight: 16 }}>
            {all
              ? "All community maintenance tickets"
              : "Your maintenance requests"}{" "}
            ({visible.length}) • Live tracking & photo verification
          </Copy>
        </View>
        {canCreateWorkOrder(user) && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Submit New Maintenance Request"
            disabled={busy}
            onPress={onCreate}
          >
            <LinearGradient
              colors={["#047857", "#065f46", "#115e59"]}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 0 }}
              style={[
                s.row,
                {
                  padding: 16,
                  borderRadius: 16,
                  borderWidth: 1,
                  borderColor: "#05966966",
                  boxShadow: "0px 4px 6px rgba(0,0,0,0.12)",
                  gap: 12,
                  flexWrap: "nowrap",
                },
              ]}
            >
              <View
                style={{
                  padding: 10,
                  borderRadius: 16,
                  backgroundColor: "#ffffff33",
                }}
              >
                <Plus size={24} color="#fff" />
              </View>
              <View style={{ flex: 1 }}>
                <Copy
                  numberOfLines={1}
                  weight="bold"
                  style={{ fontSize: 14, lineHeight: 20, color: "#fff" }}
                >
                  Submit New Maintenance Request
                </Copy>
                <Copy
                  numberOfLines={1}
                  style={{
                    color: "#d1fae5",
                    fontSize: 11,
                    lineHeight: 16.5,
                  }}
                >
                  Plumbing, electrical, appliance repair & general maintenance
                </Copy>
              </View>
            </LinearGradient>
          </Pressable>
        )}
        {loading && (
          <ActivityIndicator
            accessibilityLabel="Loading work orders"
            color="#047857"
          />
        )}
        {!!error && <ErrorNotice message={error} retry={retry} />}
        {!loading && !error && !visible.length && (
          <View style={[s.card, { alignItems: "center", paddingVertical: 40 }]}>
            <Wrench size={24} color="#059669" />
            <Copy weight="bold">
              {all
                ? "No work orders in queue"
                : "You have no active work orders"}
            </Copy>
            <Copy style={{ textAlign: "center", color: "#64748b" }}>
              {all
                ? "All maintenance tickets have been resolved or deleted."
                : 'As a resident, you only see the requests you create. Tap "New Request" above to submit a maintenance issue.'}
            </Copy>
          </View>
        )}
        {visible.map((order) => (
          <OrderCard
            key={order.id}
            order={order}
            now={now}
            position={positions.get(String(order.id)) || 0}
            user={user}
            expanded={expanded === String(order.id)}
            toggle={toggleOrder}
            busy={busy}
            removal={removals.get(`work_orders:${order.id}`)}
            onAction={onAction}
            onEdit={onEdit}
          />
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}
const OrderCard = memo(function OrderCard({
  order,
  now,
  position,
  user,
  expanded,
  toggle,
  busy,
  removal,
  onAction,
  onEdit,
}: {
  order: WorkOrder;
  onEdit: (order: WorkOrder) => void;
  now: number;
  position: number;
  user: UserProfile | null;
  expanded: boolean;
  toggle: (id: string) => void;
  busy: boolean;
  removal?: RemovalEntry;
  onAction: (
    id: string,
    action: OrderAction,
    text?: string,
    photo?: string,
  ) => Promise<boolean>;
}) {
  const dark = !!usePresentation()?.dark;
  const s = useNewsStyles();
  const q = { done: order.status === 'Done', inProgress: order.status !== 'Done' && position === 1, place: position, ahead: Math.max(0, position - 1) };
  const [spanish, setSpanish] = useState(false);
  const sourceKey = JSON.stringify([order.title, order.description, order.comments]);
  const [translation, setTranslation] = useState<{ key: string; value: TranslatedContent } | null>(null);
  const [translating, setTranslating] = useState(false);
  const [translationError, setTranslationError] = useState('');
  const translationLock = useRef(false);
  const translated = spanish && canTranslateWorkOrder(user) && translation?.key === sourceKey ? translation.value : null;
  async function toggleTranslation() {
    if (!canTranslateWorkOrder(user) || translationLock.current) return;
    if (translated) { setSpanish(false); return; }
    if (translation?.key === sourceKey) { setSpanish(true); return; }
    translationLock.current = true;
    setTranslating(true);
    setTranslationError('');
    try {
      const value = await translateWorkOrder(order);
      setTranslation({ key: sourceKey, value });
      setSpanish(true);
    } catch (e) { setTranslationError(e instanceof Error ? e.message : 'Unable to translate. Please retry.'); }
    finally { translationLock.current = false; setTranslating(false); }
  }
  // Keep the detail editor after its first open so closing preserves drafts and the exit animation.
  const [hasOpened, setHasOpened] = useState(expanded);
  if (expanded && !hasOpened) setHasOpened(true);
  const [confirm, setConfirm] = useState(false);
  const [composerFor,setComposerFor]=useState<string|null>(null);
  const [deleteComment, setDeleteComment] = useState<string | null>(null);
  const previousResolution = editableResolution(order, user);
  const editorKey = JSON.stringify([order.status, previousResolution?.id, previousResolution?.text, previousResolution?.photoUrl]);
  const [draft, setDraft] = useState<{ key: string; reply: string; photo: string } | null>(null);
  const reply = draft?.key === editorKey ? draft.reply : previousResolution?.text || '';
  const photo = draft?.key === editorKey ? draft.photo : previousResolution?.photoUrl || '';
  const setReply = (text: string) => setDraft({ key: editorKey, reply: text, photo });
  const setPhoto = (uri: string) => setDraft({ key: editorKey, reply, photo: uri });
  const [pendingPhoto, setPendingPhoto] = useState<{ key: string; asset: ImagePickerAsset } | null>(null);
  const selectedPhoto = pendingPhoto?.key === editorKey ? pendingPhoto.asset : null;
  const [picking, setPicking] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [error, setError] = useState("");
  const [media, setMedia] = useState<{ urls: string[]; index: number } | null>(
    null,
  );
  const lock = useRef(false);
  async function upload() {
    if (lock.current || busy) return;
    lock.current = true;
    setPicking(true);
    setError("");
    try {
      await pickAndUpload("work_orders", () => {}, false, undefined, {
        selectOnly: true,
        isActive: () => mounted.current,
        onSelected: assets => {
          if (mounted.current && assets[0]) setPendingPhoto({ key: editorKey, asset: assets[0] });
        },
      });
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : "Unable to attach photo.");
    } finally {
      lock.current = false;
      if (mounted.current) setPicking(false);
    }
  }
  async function act(action: OrderAction, text = "", proof = "") {
    if (lock.current || busy) return;
    if (action === "complete" && !text.trim()) {
      setError("Please describe the completed work.");
      return;
    }
    lock.current = true;
    setError("");
    try {
      let attachment = proof;
      if (action === "complete" && selectedPhoto) {
        setUploading(true);
        setProgress(null);
        const files = await pickAndUpload("work_orders",
          value => { if (mounted.current) setProgress(value); }, false,
          { recordId: String(order.id), collection: "work_orders" }, {
            assets: [selectedPhoto],
            isActive: () => mounted.current,
            onUploaded: file => {
              if (!mounted.current) return;
              setPhoto(file.url);
              setPendingPhoto(null);
            },
          });
        if (!mounted.current || !files[0]) return;
        attachment = files[0].url;
      }
      if (!mounted.current) return;
      if (await onAction(String(order.id), action, text, attachment)) {
        if (!mounted.current) return;
        setDraft(null);
        setPendingPhoto(null);
        setDeleteComment(null);
      }
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : "Unable to save work order.");
    } finally {
      lock.current = false;
      if (mounted.current) { setUploading(false); setProgress(null); }
    }
  }
  const disabled = busy || uploading;
  return (
    <View
      style={[
        s.card,
        {
          padding: expanded ? 14 : 12,
          borderWidth: q.inProgress ? 2 : 1,
          borderColor:
            expanded || q.inProgress
              ? "#10b981"
              : q.done
                ? dark
                  ? "#1e293b"
                  : "#d6d3d1"
                : dark
                  ? "#1e293b"
                  : "#e7e5e4",
          backgroundColor: dark ? "#0f172ae6" : q.done ? "#f5f5f4" : "#fff",
          boxShadow: expanded
            ? "0px 4px 6px rgba(0,0,0,0.1)"
            : "0px 1px 2px rgba(0,0,0,0.04)",
          opacity: q.done ? 0.65 : 1,
          gap: 0,
        },
      ]}
    >
      <View style={[s.row, { flexWrap: "nowrap", gap: 4 }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${expanded ? "Collapse" : "Expand"} ${order.code}: ${order.title}`}
          accessibilityState={{ expanded }}
          onPress={() => toggle(String(order.id))}
          style={[
            s.row,
            { flex: 1, flexWrap: "nowrap", minHeight: 40, gap: 6 },
          ]}
        >
          <Ticket code={order.code} done={q.done} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Copy
              accessibilityLabel={order.category}
              numberOfLines={1}
              weight="bold"
              style={{
                fontSize: 10,
                lineHeight: 15,
                color: dark
                  ? q.done
                    ? "#94a3b8"
                    : "#6ee7b7"
                  : q.done
                    ? "#78716c"
                    : "#065f46",
                backgroundColor: dark
                  ? q.done
                    ? "#1e293b"
                    : "#022c2280"
                  : q.done
                    ? "#e7e5e4"
                    : "#ecfdf5",
                borderRadius: 20,
                paddingHorizontal: 8,
                paddingVertical: 2,
                borderWidth: 1,
                borderColor: dark
                  ? q.done
                    ? "#334155"
                    : "#065f46"
                  : q.done
                    ? "#d6d3d1"
                    : "#a7f3d0",
                alignSelf: "flex-start",
              }}
            >
              {order.categoryEmoji} {order.category}
            </Copy>
            <Copy
              numberOfLines={expanded ? undefined : 1}
              title
              weight="bold"
              style={{
                fontSize: 14,
                lineHeight: 19.25,
                color:
                  expanded && !q.done
                    ? dark
                      ? "#34d399"
                      : "#047857"
                    : undefined,
                textDecorationLine: q.done ? "line-through" : "none",
              }}
            >
              {translated?.title || order.title}
            </Copy>
            {!q.done && !expanded && <Copy style={{color: "#78716c", fontSize: 10, lineHeight: 15}}>{relativePostedTime(order.createdAt, now, "Just requested")}</Copy>}
          </View>
        </Pressable>
          {canEditRequest(order,user) && <Pressable accessibilityRole="button" accessibilityLabel="Edit work order" disabled={busy} onPress={() => onEdit(order)} style={{width:44,height:44,alignItems:'center',justifyContent:'center'}}><Pencil size={17} color="#059669"/></Pressable>}
        {!expanded && canTranslateWorkOrder(user) && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              spanish ? "Show original English" : "Translate to Spanish"
            }
            disabled={translating}
            onPress={() => void toggleTranslation()}
            hitSlop={10}
            style={{
              width: 28,
              height: 28,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: 12,
              borderWidth: 1,
              borderColor: dark ? "#1e293b" : "#e7e5e4",
              backgroundColor: dark ? "#1e293be6" : "#f5f5f4e6",
            }}
          >
            {translating ? <ActivityIndicator size="small" /> : translated ? (
              <Copy weight="extra">ES</Copy>
            ) : (
              <Languages size={14} color="#78716c" />
            )}
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            expanded ? "Collapse" : "Expand work order details"
          }
          accessibilityState={{ expanded }}
          onPress={() => toggle(String(order.id))}
          hitSlop={6}
          style={{
            width: 36,
            height: 36,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 16,
            borderWidth: 1,
            borderColor: expanded
              ? "#10b981"
              : q.done
                ? dark
                  ? "#334155"
                  : "#d6d3d1"
                : dark
                  ? "#1e293b"
                  : "#e7e5e4",
            backgroundColor: expanded
              ? "#059669"
              : q.done
                ? dark
                  ? "#1e293bcc"
                  : "#e7e5e4cc"
                : dark
                  ? "#1e293be6"
                  : "#f5f5f4e6",
            transform: [{ rotate: expanded ? "180deg" : "0deg" }],
          }}
        >
          <ChevronDown
            strokeWidth={2.5}
            size={20}
            color={expanded ? "white" : dark ? "#cbd5e1" : "#44403c"}
          />
        </Pressable>
      </View>
      {!!translationError && canTranslateWorkOrder(user) && <ErrorNotice message={translationError} />}
      <DeleteFeedback entry={removal} />
      {(expanded || hasOpened) && <Collapsible open={expanded}>
        <View
          style={[
            s.row,
            {
              borderTopWidth: 1,
              borderColor: dark ? "#1e293b" : "#e7e5e4",
              paddingTop: 10,
            },
          ]}
        >
          <View
            style={{
              paddingHorizontal: 12,
              paddingVertical: 4,
              borderRadius: 20,
              borderWidth: 1,
              borderColor: q.done
                ? dark
                  ? "#334155"
                  : "#d6d3d1"
                : q.inProgress
                  ? "#10b981"
                  : dark
                    ? "#92400e"
                    : "#fcd34d",
              backgroundColor: q.done
                ? dark
                  ? "#1e293b"
                  : "#e7e5e4"
                : q.inProgress
                  ? "#047857"
                  : dark
                    ? "#451a0399"
                    : "#fef3c7",
            }}
          >
            <Copy
              weight="bold"
              style={{
                color: q.inProgress
                  ? "#fff"
                  : q.done
                    ? dark
                      ? "#94a3b8"
                      : "#57534e"
                    : dark
                      ? "#fcd34d"
                      : "#92400e",
                lineHeight: 16,
              }}
            >
              {q.done
                ? "✓ Completed (Done)"
                : q.inProgress
                  ? "In Progress"
                  : q.place > 0 ? `Queued #${q.place - 1}` : "Queue position updating"}
            </Copy>
          </View>
          {canTranslateWorkOrder(user) && <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              spanish ? "Show original English" : "Translate to Spanish"
            }
            disabled={translating}
            onPress={() => void toggleTranslation()}
            hitSlop={8}
            style={[
              s.row,
              {
                gap: 6,
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: 99,
                borderWidth: 1,
                borderColor: dark ? "#1e40af" : "#bfdbfe",
                backgroundColor: dark ? "#17255499" : "#eff6ff",
              },
            ]}
          >
            <Languages size={14} color={dark ? "#93c5fd" : "#2563eb"} />
            <Copy
              weight="bold"
              style={{ lineHeight: 16, color: dark ? "#93c5fd" : "#1d4ed8" }}
            >
              {translating ? "Translating…" : translated ? "English" : "Translate"}
            </Copy>
          </Pressable>}
          {canDeleteWorkOrder(order, user) &&
            (confirm ? (
              <DeleteConfirmation prompt="Delete this work order?" disabled={disabled}
                onCancel={() => setConfirm(false)} onConfirm={() => void onAction(String(order.id), "delete")} />
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Delete work order"
                disabled={disabled || removal?.state === "working"}
                onPress={() => setConfirm(true)}
                hitSlop={8}
                style={{
                  padding: 8,
                  width: 32,
                  height: 32,
                  marginLeft: "auto",
                }}
              >
                <Trash2 size={16} color="#a8a29e" />
              </Pressable>
            ))}
        </View>
        {!!order.description && (
          <View
            style={[
              s.card,
              { backgroundColor: dark ? "#1e293bb3" : "#fafaf9", padding: 12 },
            ]}
          >
            <Copy style={{ fontSize: 14, lineHeight: 22 }}>
              {translated?.description || order.description}
            </Copy>
          </View>
        )}
        {!!order.photos?.length && (
          <View style={{ gap: 10, width: "100%" }}>
            {order.photos.map((uri, index) => (
              <Pressable
                key={`${uri}-${index}`}
                accessibilityRole="button"
                accessibilityLabel={`Open work order photo ${index + 1}`}
                onPress={() => setMedia({ urls: order.photos!, index })}
                style={{ width: "100%", height: 190, borderRadius: 16, overflow: "hidden", backgroundColor: "#0c0a09", alignSelf: "center" }}
              >
                <PrivateImage
                  source={{ uri }}
                  resizeMode="cover"
                  style={{ width: "100%", height: "100%" }}
                />
              </Pressable>
            ))}
          </View>
        )}
        <Copy weight="bold" style={{ fontSize: 12, lineHeight: 18 }}>
          📍 {order.unit} •{" "}
          <Copy>
            Requested by{" "}
            {isWorkOrderCreator(order, user)
              ? "You"
              : order.userName || "Resident"}
          </Copy>
        </Copy>
        <Copy style={{ color: "#78716c", fontSize: 11, lineHeight: 16.5 }}>
          {order.statusNote} • {q.done ? order.timeAgo : relativePostedTime(order.createdAt, now, "Just requested")}
          {order.completedAt
            ? ` • ${new Date(order.completedAt).toLocaleString()}`
            : ""}
        </Copy>
        {!!order.comments?.length && (
          <View
            style={{
              gap: 10,
              borderTopWidth: 1,
              borderColor: dark ? "#1e293b" : "#e7e5e4",
              paddingTop: 12,
            }}
          >
            <Copy weight="bold" style={{ fontSize: 10, color: "#78716c" }}>
              Crew Updates & Replies ({order.comments.length})
            </Copy>
            {order.comments.map((c) => (
              <View
                key={c.id}
                style={[
                  s.card,
                  { backgroundColor: dark ? "#17255480" : "#eff6ff" },
                ]}
              >
                <Copy weight="bold">
                  {c.author} • {c.role} <Copy>{c.timestamp}</Copy>
                </Copy>
                <Copy>{translated?.comments[c.id] || c.text}</Copy>
                {(isAdmin(user) || isVip(user)) && isResolutionComment(order, c) && (
                  deleteComment === String(c.id) ? <View style={{gap:8}}>
                    <Copy>Delete this crew resolution comment? The ticket status will stay unchanged.</Copy>
                    <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>
                      <Action label="Confirm Delete" disabled={disabled} onPress={() => void act('deleteComment', String(c.id))} />
                      <Action label="Cancel" disabled={disabled} onPress={() => setDeleteComment(null)} />
                    </View>
                  </View> : <Pressable accessibilityRole="button" accessibilityLabel="Delete Comment" disabled={disabled} onPress={() => setDeleteComment(String(c.id))} style={{flexDirection:'row',alignItems:'center',gap:6,paddingVertical:8}}>
                    <Trash2 size={16} color="#b91c1c"/><Copy style={{color:'#b91c1c'}}>Delete Comment</Copy>
                  </Pressable>
                )}
                {!!c.photoUrl && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Open resolution photo"
                    onPress={() => setMedia({ urls: [c.photoUrl!], index: 0 })}
                    style={{ width: "100%", height: 190, borderRadius: 16, overflow: "hidden", backgroundColor: "#0c0a09", alignSelf: "center" }}
                  >
                    <PrivateImage
                      source={{ uri: c.photoUrl }}
                      resizeMode="cover"
                      style={{ width: "100%", height: "100%" }}
                    />
                  </Pressable>
                )}
              </View>
            ))}
          </View>
        )}
        {isCrew(user) && (
          <View
            style={{
              gap: 12,
              borderTopWidth: 2,
              borderStyle: "dotted",
              borderColor: "#d6d3d1",
              paddingTop: 14,
            }}
          >
            <Copy weight="extra" style={{ color: "#1e3a8a" }}>
              🛠 Crew Comments
            </Copy>
            {q.done ? (
              <View style={s.row}>
                <Copy weight="bold">✓ Marked as Done</Copy>
                <Action
                  label="Reopen"
                  icon={RotateCcw}
                  tone="light"
                  disabled={disabled}
                  onPress={() => void act("reopen")}
                />
              </View>
            ) : (
              <>
                <View style={[s.card, { backgroundColor: "#fafaf9" }]}>
                  <Copy weight="bold">
                    Describe the completed work; a picture is optional
                  </Copy>
                  <View style={{gap:6}}>
                    <View style={{flexDirection:'row',alignItems:'center',gap:8}}>
                      <Copy weight="bold" style={{flex:1,minWidth:0,textTransform:'uppercase',color:'#57534e'}}>Resolution Note / Description *</Copy>
                      {canTranslateWorkOrder(user)&&<Action label="Translate" icon={Languages} tone="light" size="large" disabled={disabled||picking} onPress={()=>setComposerFor(editorKey)}/>}
                    </View>
                    <TextInput accessibilityLabel="Resolution Note / Description *" value={reply} onChangeText={setReply} multiline editable={!disabled}
                      keyboardActionSpace={96}
                      placeholder="e.g. Replaced faulty washer, pressure tested at 45 PSI, tested lines."
                      placeholderTextColor="#a8a29e" style={[s.input,{minHeight:90,textAlignVertical:'top'}]}/>
                  </View>
                  <Action
                    label={photo || selectedPhoto ? "Replace Photo" : "Add Photo"}
                    icon={Camera}
                    tone="light"
                    disabled={disabled || picking}
                    onPress={() => void upload()}
                  />
                  {uploading && <Copy>{progress === null ? "Preparing photo…" : `Uploading photo… ${progress}%`}</Copy>}
                  {!!(selectedPhoto || photo) && (
                    <PrivateImage
                      source={{ uri: selectedPhoto?.uri || photo }}
                      style={{ width: 100, height: 100, borderRadius: 12 }}
                    />
                  )}
                  {!!(selectedPhoto || photo) && <Action label="Remove Photo" icon={Trash2} tone="rose" compact disabled={disabled || picking} onPress={() => { setPhoto(""); setPendingPhoto(null); }} />}
                  {!!error && <ErrorNotice message={error} />}
                  <Action
                    label="Submit a Reply & Mark as Done"
                    icon={CheckCircle2}
                    disabled={disabled || picking || !reply.trim()}
                    onPress={() => void act("complete", reply, photo)}
                  />
                </View>
              </>
            )}
          </View>
        )}
      </Collapsible>}
      {composerFor===editorKey&&expanded&&!q.done&&isCrew(user)&&canTranslateWorkOrder(user)&&(
        <TranslationComposer key={`${user?.id}/${order.id}/${editorKey}`} user={user} draft={reply} disabled={disabled} onClose={()=>setComposerFor(null)}
          onUse={text=>{if(mounted.current&&!disabled)setReply(text);}}/>
      )}
      {media && (
        <MarketplaceGallery
          media={media.urls.map((url) => ({ type: "image", url }))}
          initialIndex={media.index}
          title={`${order.code}: ${order.title}`}
          onClose={() => setMedia(null)}
        />
      )}
    </View>
  );
});
