declare module 'virtual:tactus-pseudo-messages' {
  const messages: Record<
    string,
    import('react-intl').MessageFormatElement[]
  > | null;
  export default messages;
}
