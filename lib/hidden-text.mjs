// Text a person is asked to approve must be the text that counts. These characters show nothing, look like a plain space, or change the
// order in which the rest is read: control and format characters (zero-width, right-to-left overrides…), fillers and unusual spaces.
// Line breaks, tabs, the wide space of Chinese and Japanese text and the joins inside an emoji are what they look like.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}\u2800]/u;
const EMOJI = /\p{Extended_Pictographic}\uFE0F?(?:\u200D\p{Extended_Pictographic}\uFE0F?)*/gu;
export const hidesText = s => HIDDEN.test(String(s ?? '').replace(EMOJI, 'x').replace(/\r\n|[\n\t \u3000]/g, ''));
