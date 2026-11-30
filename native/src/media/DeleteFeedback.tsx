import { View } from "react-native";
import { Action, Copy } from "../news/ui";
import type { RemovalEntry } from "./removalQueue";

export function DeleteConfirmation({ prompt, disabled, onCancel, onConfirm }: {
  prompt: string;
  disabled: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return <View style={{flexDirection:"row",flexWrap:"wrap",alignItems:"center",gap:8,paddingVertical:8,maxWidth:"100%"}}>
    <Copy style={{flexShrink:1}}>{prompt}</Copy>
    <Action compact label="Yes" tone="rose" disabled={disabled} onPress={() => { onCancel(); onConfirm(); }}/>
    <Action compact label="Cancel" tone="light" onPress={onCancel}/>
  </View>;
}

export function DeleteFeedback({ entry }: { entry?: RemovalEntry }) {
  if (!entry || entry.state === "removed") return null;
  return <View accessibilityLiveRegion="polite">
    <Copy style={{fontSize:12, opacity:0.8}}>
      {entry.state === "working" ? "Deleting…" : entry.error}
    </Copy>
  </View>;
}
