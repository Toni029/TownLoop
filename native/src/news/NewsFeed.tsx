import { ScrollView } from '../keyboard/KeyboardScrollView';
import { usePresentation } from "../shell/TownLoopShell";
import { hasUploadedNewsletter } from "./model";
import { useReducedMotion } from "../home/hooks";
import { useState, useEffect } from "react";
import {
  Animated,
  ActivityIndicator,
  Pressable,

  View,
} from "react-native";
import Svg, { Defs, RadialGradient, Stop, Circle } from "react-native-svg";
import { LinearGradient } from "expo-linear-gradient";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  BookOpen,
  Download,
  Upload,
  Sparkles,
  Trash2,
  CalendarCheck,
  Pin,
  Plus,
  Edit3,
  Clock,
  MapPin,
  Users,
  Check,
  CalendarPlus,
} from "lucide-react-native";
import type {
  CommunityRsvpEvent,
  NewsletterConfig,
  PinnedHighlight,
} from "../models";
import {
  Action,
  Badge,
  Copy,
  ErrorNotice,
  IconAction,
  NewsDialog,
  useNewsFonts,
  useNewsStyles,
} from "./ui";
export type NewsAction =
  | {
      type:
        | "open"
        | "download"
        | "upload"
        | "analyze"
        | "remove"
        | "addEvent"
        | "pin";
    }
  | { type: "rsvp" | "editEvent" | "deleteEvent"; event: CommunityRsvpEvent }
  | { type: "deleteHighlight" | "editHighlight"; highlight: PinnedHighlight };
export type FeedProps = {
  events: CommunityRsvpEvent[];
  highlights: PinnedHighlight[];
  newsletter: NewsletterConfig | null;
  loading: boolean;
  error: string;
  retry: () => void;
  manager: boolean;
  busy: boolean;
  onAction: (action: NewsAction) => void;
};
export function NewsFeed({
  events,
  highlights,
  newsletter,
  loading,
  error,
  retry,
  manager,
  busy,
  onAction,
}: FeedProps) {
  const dark = !!usePresentation()?.dark;
  const s = useNewsStyles();
  const [tab, setTab] = useState<"events" | "highlights">("events");
  const [storyId, setStoryId] = useState<string | null>(null);
  const story = highlights.find((item) => String(item.id) === storyId);
  const [confirm, setConfirm] = useState(false);
  const [fade] = useState(() => new Animated.Value(1));
  const reduced = useReducedMotion();
  useEffect(() => {
    fade.setValue(reduced ? 1 : 0);
    const animation = Animated.timing(fade, {
      toValue: 1,
      duration: reduced ? 0 : 200,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [tab, fade, reduced]);
  useNewsFonts();
  const removed = !!newsletter?.isRemoved;
  const available = hasUploadedNewsletter(newsletter);
  const act =
    (
      type:
        | "open"
        | "download"
        | "upload"
        | "analyze"
        | "remove"
        | "addEvent"
        | "pin",
    ) =>
    () =>
      onAction({ type });
  return (
    <SafeAreaView
      edges={["left", "right"]}
      style={{ flex: 1, backgroundColor: "transparent" }}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingTop: 16,
          paddingBottom: 128,
          gap: 16,
        }}
      >
        <View style={{ gap: 6 }}>
          <View>
            <Copy
              accessibilityRole="header"
              weight="serif"
              style={{ fontSize: 20, lineHeight: 27, color: "#1e293b" }}
            >
              Community Bulletin
            </Copy>
            <Copy style={{ color: "#78716c" }}>
              Announcements, upcoming events, and official gazette
            </Copy>
          </View>
          {manager && (
            <View style={{ alignSelf: "flex-start" }}>
              <View
                style={{
                  backgroundColor: dark ? "#022c22cc" : "#d1fae5",
                  borderWidth: 1,
                  borderColor: "#6ee7b7",
                  borderRadius: 20,
                  paddingHorizontal: 10,
                  paddingVertical: 4,
                }}
              >
                <Copy
                  weight="bold"
                  style={{ fontSize: 11, color: dark ? "#a7f3d0" : "#065f46" }}
                >
                  Admin / VIP Management Mode
                </Copy>
              </View>
            </View>
          )}
        </View>
        <LinearGradient
          colors={["#0f172a", "#1e293b"]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={{
            borderRadius: 30,
            padding: 20,
            gap: 0,
            overflow: "hidden",
            boxShadow: "0px 4px 6px rgba(0,0,0,0.12)",
          }}
        >
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              right: -40,
              bottom: -40,
              width: 210,
              height: 210,
            }}
          >
            <Svg width={210} height={210}>
              <Defs>
                <RadialGradient id="publicationGlow">
                  <Stop offset="0" stopColor="#10b981" stopOpacity={0.13} />
                  <Stop offset="1" stopColor="#10b981" stopOpacity={0} />
                </RadialGradient>
              </Defs>
              <Circle cx={105} cy={105} r={105} fill="url(#publicationGlow)" />
            </Svg>
          </View>
          <View style={[s.row, { justifyContent: "space-between" }]}>
            <View style={[s.row, { maxWidth: "100%", flexShrink: 1 }]}>
              <View
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 2,
                  borderRadius: 20,
                  borderWidth: 1,
                  borderColor: "#10b9814d",
                  backgroundColor: "#022c22b3",
                }}
              >
                <Copy
                  weight="extra"
                  style={{
                    color: "#34d399",
                    fontSize: 11,
                    lineHeight: 16.5,
                    letterSpacing: 1,
                  }}
                >
                  OFFICIAL PUBLICATION
                </Copy>
              </View>
              {available && <Badge tone="sky">Custom Upload</Badge>}
            </View>
            <Copy style={{ fontSize: 11, lineHeight: 16.5, color: "#94a3b8" }}>
              {available ? newsletter?.monthEdition : "The Breeze"}
            </Copy>
          </View>
          <Copy
            weight="serif"
            titleOnDark
            style={{
              fontSize: 20,
              lineHeight: 25,
              marginTop: 8,
              color: removed ? "#fda4af" : "white",
            }}
          >
            {removed
              ? "Newsletter Currently Removed"
              : available
                ? newsletter?.editionTitle || "Community Newsletter"
                : "No Newsletter Uploaded"}
          </Copy>
          <Copy style={{ color: "#cbd5e1", lineHeight: 19.5, marginTop: 8 }}>
            {removed
              ? "The publication was removed. Admins and VIP residents can upload a new edition (.pdf or document) to share with the community."
              : available
                ? newsletter?.description || "Community newsletter"
                : "No newsletter is currently published."}
          </Copy>
          <View style={{ marginTop: 16, gap: 10 }}>
            {available && (
              <View style={{ flexDirection: "row", gap: 10 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Action tone="emerald" label="Open PDF" icon={BookOpen} onPress={act("open")} disabled={loading || busy || !newsletter} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Action label="Download Edition" icon={Download} tone="glass" onPress={act("download")} disabled={loading || busy || !newsletter} />
                </View>
              </View>
            )}
            {manager && (
              <>
                <View style={{ flexDirection: "row", gap: 10 }}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Action label={"Upload New PDF"} icon={Upload} tone="sky" onPress={act("upload")} disabled={busy} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    {available && <Action label={busy ? "Working…" : "Re-analyze with AI"} icon={Sparkles} tone="amber" onPress={act("analyze")} disabled={busy || !newsletter} />}
                  </View>
                </View>
                {available && (
                  <View style={{ flexDirection: "row", gap: 10 }}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Action label={confirm ? "Confirm Remove PDF" : "Remove PDF"} tone="rose" icon={Trash2} onPress={() => {
                        if (confirm) { setConfirm(false); onAction({ type: "remove" }); }
                        else setConfirm(true);
                      }} disabled={busy || !newsletter} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      {confirm && <Action label="Cancel" tone="dark" onPress={() => setConfirm(false)} />}
                    </View>
                  </View>
                )}
              </>
            )}
          </View>
        </LinearGradient>
        {!!error && <ErrorNotice message={error} retry={retry} />}
        {loading && (
          <ActivityIndicator
            accessibilityLabel="Loading community news"
            color="#047857"
          />
        )}
        <LinearGradient
          colors={
            dark
              ? ["#022c2299", "#0f172a", "#042f2e80"]
              : ["#ecfdf5", "#f2f7f4", "#f0fdfa"]
          }
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={[
            s.row,
            {
              padding: 8,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: dark ? "#065f46b3" : "#a7f3d0",
              alignItems: "stretch",
              flexWrap: "nowrap",
            },
          ]}
        >
          {(["events", "highlights"] as const).map((key) => {
            const selected = key === tab;
            const Icon = key === "events" ? CalendarCheck : Pin;
            return (
              <Pressable
                key={key}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                onPress={() => setTab(key)}
                style={{
                  flex: 1,
                  minHeight: 78,
                  justifyContent: "center",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 12,
                  borderRadius: 12,
                  backgroundColor: selected ? "#047857" : "transparent",
                }}
              >
                <View style={s.row}>
                  <Icon
                    size={16}
                    color={selected ? "#fff" : dark ? "#a7f3d0" : "#064e3b"}
                  />
                  <View
                    style={{
                      backgroundColor: selected
                        ? "#065f46"
                        : dark
                          ? "#064e3b"
                          : "#d1fae5",
                      borderRadius: 20,
                      paddingHorizontal: 6,
                      paddingVertical: 2,
                    }}
                  >
                    <Copy
                      weight="bold"
                      style={{
                        fontSize: 10,
                        lineHeight: 15,
                        color: selected
                          ? "#d1fae5"
                          : dark
                            ? "#a7f3d0"
                            : "#065f46",
                      }}
                    >
                      {key === "events" ? events.length : highlights.length}
                    </Copy>
                  </View>
                </View>
                <Copy
                  weight="extra"
                  style={{
                    fontSize: 14,
                    lineHeight: 20,
                    textAlign: "center",
                    color: selected ? "#fff" : dark ? "#a7f3d0" : "#064e3b",
                  }}
                >
                  {key === "events"
                    ? "RSVP Upcoming Events"
                    : "Pinned Highlights"}
                </Copy>
              </Pressable>
            );
          })}
        </LinearGradient>
        <Animated.View style={{ gap: 12, opacity: fade, paddingTop: 4 }}>
          <View style={[s.row, { justifyContent: "space-between" }]}>
            <View style={s.row}>
              {tab === "events" ? (
                <CalendarCheck size={16} color="#047857" />
              ) : (
                <Pin size={16} color="#d97706" />
              )}
              <Copy title weight="extra" style={{ fontSize: 14 }}>
                {tab === "events"
                  ? "Upcoming Events & RSVP"
                  : "Pinned Highlights"}
              </Copy>
            </View>
            <View style={s.row}>
              {tab === "highlights" && (
                <Badge tone="amber" pill>
                  Priority Notices
                </Badge>
              )}
              {manager && (
                <Action
                  compact
                  label={tab === "events" ? "Add Event" : "Pin Notice"}
                  icon={Plus}
                  tone={tab === "events" ? "green" : "amber"}
                  onPress={act(tab === "events" ? "addEvent" : "pin")}
                  disabled={busy}
                />
              )}
            </View>
          </View>
          {!loading &&
            !error &&
            (tab === "events" ? events.length : highlights.length) === 0 && (
              <View
                style={[s.card, { alignItems: "center", paddingVertical: 30 }]}
              >
                {tab === "events" ? (
                  <CalendarCheck size={32} color="#a8a29e" />
                ) : (
                  <Pin size={28} color="#a8a29e" />
                )}
                <Copy weight="bold">
                  {tab === "events"
                    ? "No upcoming RSVP events scheduled."
                    : "No pinned highlights at this time."}
                </Copy>
                {manager && tab === "events" && (
                  <Action
                    label="Create First Event"
                    icon={Plus}
                    onPress={act("addEvent")}
                  />
                )}
              </View>
            )}
          {tab === "events"
            ? events.map((event) => (
                <View key={String(event.id)} style={s.card}>
                  {manager && (
                    <View
                      style={{
                        position: "absolute",
                        right: 8,
                        top: 8,
                        zIndex: 1,
                        flexDirection: "row",
                      }}
                    >
                      <IconAction
                        label={`Edit event "${event.title}"`}
                        icon={Edit3}
                        disabled={busy}
                        onPress={() => onAction({ type: "editEvent", event })}
                      />
                      <IconAction
                        label={`Delete event "${event.title}"`}
                        icon={Trash2}
                        disabled={busy}
                        onPress={() => onAction({ type: "deleteEvent", event })}
                      />
                    </View>
                  )}
                  <View
                    style={{
                      flexDirection: "row",
                      gap: 12,
                      paddingTop: manager ? 34 : 0,
                    }}
                  >
                    <View
                      style={{
                        minWidth: 76,
                        minHeight: 86,
                        padding: 10,
                        alignSelf: "flex-start",
                        borderRadius: 12,
                        backgroundColor: dark ? "#1e293b" : "#f5f5f4",
                        borderWidth: 1,
                        borderColor: dark ? "#334155" : "#e7e5e4",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Copy
                        weight="extra"
                        style={{
                          fontSize: 15,
                          lineHeight: 22,
                          color: dark ? "#34d399" : "#065f46",
                          letterSpacing: 1,
                        }}
                      >
                        {event.month}
                      </Copy>
                      <Copy
                        weight="extra"
                        style={{ fontSize: 30, lineHeight: 38 }}
                      >
                        {event.day}
                      </Copy>
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
                      <View style={s.row}>
                        <Badge>{event.category}</Badge>
                        {!!event.deadline && (
                          <Badge tone="amber">{event.deadline}</Badge>
                        )}
                        {event.userRsvp && <Badge>✓ You&apos;re Going</Badge>}
                      </View>
                      <Copy
                        weight="bold"
                        title
                        style={{ fontSize: 14, lineHeight: 20 }}
                      >
                        {event.title}
                      </Copy>
                      <Copy style={{ color: "#57534e", lineHeight: 19.5 }}>
                        {event.description}
                      </Copy>
                      <View
                        style={[
                          s.row,
                          { marginTop: 5, columnGap: 12, rowGap: 4 },
                        ]}
                      >
                        <View style={[s.row, { gap: 7, flexWrap: "nowrap", flexShrink: 1 }]}>
                          <Clock size={20} color={dark ? "#6ee7b7" : "#047857"} />
                          <Copy weight="bold" style={{ color: "#57534e", fontSize: 18, lineHeight: 26, flexShrink: 1 }}>
                            {event.time}
                          </Copy>
                        </View>
                        <View
                          style={[
                            s.row,
                            { gap: 4, flexWrap: "nowrap", flexShrink: 1 },
                          ]}
                        >
                          <MapPin size={12} color="#a8a29e" />
                          <Copy
                            style={{
                              color: "#78716c",
                              fontSize: 11,
                              flexShrink: 1,
                            }}
                          >
                            {event.location}
                          </Copy>
                        </View>
                      </View>
                    </View>
                  </View>
                  <View
                    style={[
                      s.row,
                      {
                        borderTopWidth: 1,
                        borderColor: dark ? "#1e293b" : "#f5f5f4",
                        paddingTop: 10,
                        justifyContent: "space-between",
                      },
                    ]}
                  >
                    <View style={[s.row, { gap: 4, flex: 1 }]}>
                      <Users size={14} color="#a8a29e" />
                      <Copy style={{ color: "#78716c" }}>
                        <Copy weight="bold">{event.attendeesCount}</Copy>{" "}
                        neighbors attending
                      </Copy>
                      {typeof event.spotsLeft === "number" && (
                        <Badge tone="amber">
                          ({event.spotsLeft} spots left)
                        </Badge>
                      )}
                    </View>
                    <Action
                      size="large"
                      label={event.userRsvp ? "RSVP'd ✓" : "+ RSVP"}
                      icon={event.userRsvp ? Check : CalendarPlus}
                      tone={event.userRsvp ? "light" : "green"}
                      disabled={busy}
                      onPress={() => onAction({ type: "rsvp", event })}
                    />
                  </View>
                </View>
              ))
            : highlights.map((h) => (
                <LinearGradient
                  key={h.id}
                  colors={
                    dark
                      ? ["#0f172a", "#0f172a", "#1e293be6"]
                      : ["#fffbeb", "#fffdf9", "#fffbeb80"]
                  }
                  style={[
                    s.card,
                    { borderColor: dark ? "#1e293b" : "#fde68a", gap: 6 },
                  ]}
                >
                  {manager && (
                    <View
                      style={{
                        position: "absolute",
                        right: 8,
                        top: 8,
                        zIndex: 1,
                        flexDirection: "row",
                        gap: 4,
                      }}
                    >
                      <IconAction
                        label={`Edit highlight "${h.title}"`}
                        icon={Edit3}
                        onPress={() => onAction({ type: "editHighlight", highlight: h })}
                        disabled={busy}
                      />
                      <IconAction
                        label={`Unpin highlight "${h.title}"`}
                        icon={Trash2}
                        onPress={() =>
                          onAction({ type: "deleteHighlight", highlight: h })
                        }
                        disabled={busy}
                      />
                    </View>
                  )}
                  <Pressable accessibilityRole="button" accessibilityLabel={`Read story: ${h.title}`} onPress={() => setStoryId(String(h.id))} style={{ gap: 10 }}>
                  <View
                    style={[
                      s.row,
                      {
                        paddingRight: manager ? 76 : 0,
                        justifyContent: "space-between",
                      },
                    ]}
                  >
                    <Badge tone="amber" uppercase>
                      {h.category}
                    </Badge>
                    {!!h.authorLabel && (
                      <Copy style={{ fontSize: 10, color: "#78716c" }}>
                        {h.authorLabel}
                      </Copy>
                    )}
                  </View>
                  <Copy
                    weight="bold"
                    title
                    style={{ fontSize: 20, lineHeight: 28, paddingRight: manager ? 76 : 0 }}
                  >
                    {h.title}
                  </Copy>
                  <Copy style={{ color: "#57534e", lineHeight: 19.5 }}>
                    {h.description || h.summary}
                  </Copy>
                  <Copy weight="bold" style={{ color: dark ? "#fcd34d" : "#92400e", marginTop: 4 }}>Read story →</Copy>
                  </Pressable>
                </LinearGradient>
              ))}
        </Animated.View>
      </ScrollView>
      {!!story && (
        <NewsDialog title="Pinned story" tone="amber" icon={BookOpen} maxWidth={760} onClose={() => setStoryId(null)}>
          <Copy accessibilityRole="header" weight="bold" style={{ fontSize: 28, lineHeight: 38, flexShrink: 1 }}>{story.title}</Copy>
          {!!(story.category || story.authorLabel) && <Copy weight="semi" style={{ fontSize: 16, lineHeight: 24, color: "#78716c" }}>{[story.category, story.authorLabel].filter(Boolean).join(" · ")}</Copy>}
          <Copy selectable style={{ fontSize: 22, lineHeight: 34 }}>{story.description || story.summary}</Copy>
          <Action size="large" label="Close story" onPress={() => setStoryId(null)} />
        </NewsDialog>
      )}
    </SafeAreaView>
  );
}
