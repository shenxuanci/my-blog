export function createApiClient({ fetch }) {
  async function get(type) {
    const response = await fetch(`/api/newsState?type=${encodeURIComponent(type)}`, { credentials: "same-origin" });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || !json.success) throw new Error(json.error || `HTTP ${response.status}`);
    return json.data;
  }
  return { get };
}
