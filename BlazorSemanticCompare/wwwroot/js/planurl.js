// Loads a plan from a URL given in the page's ?planUrl= parameter (used by the ledger dashboard).
// The browser fetches the plan, so only local sources are allowed: this is a convenience for local
// tools, not a general "fetch any URL" feature. Stream the bytes to Blazor rather than awaiting
// a network round trip for every small text chunk. Server-side plan validation still applies.
const maxPlanBytes = 20_000_000;

function isLocalUrl(value) {
    let url;
    try { url = new URL(value); } catch { return false; }
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    const host = url.hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
}

export async function loadPlanFromUrl(dotNetRef, planUrl, planName) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    try {
        if (!isLocalUrl(planUrl)) throw new Error("planUrl must point to localhost or a *.localhost host.");
        const response = await fetch(planUrl, {
            credentials: "omit", cache: "no-store", signal: controller.signal, redirect: "error"
        });
        if (!response.ok) {
            let detail = "";
            try { detail = (await response.json()).error ?? ""; } catch { /* not JSON */ }
            throw new Error(`Fetching the plan failed: HTTP ${response.status}${detail ? ` - ${detail}` : ""}`);
        }
        if (Number(response.headers.get("Content-Length")) > maxPlanBytes)
            throw new Error("Plan exceeds 20 MB.");
        const plan = await response.arrayBuffer();
        clearTimeout(timeout);
        if (plan.byteLength === 0) throw new Error("The plan is empty.");
        if (plan.byteLength > maxPlanBytes) throw new Error("Plan exceeds 20 MB.");

        const stream = DotNet.createJSStreamReference(plan);
        try {
            const result = await dotNetRef.invokeMethodAsync("CompletePlanUrl", stream, planName ?? "");
            if (result && result.success === false) throw new Error(result.error ?? "Import failed.");
        } finally {
            // Also release the browser buffer if the circuit disconnects before .NET receives it.
            DotNet.disposeJSObjectReference(stream);
        }
    } catch (error) {
        const message = controller.signal.aborted
            ? "Fetching the plan timed out after 30 seconds."
            : error?.message ?? String(error);
        await dotNetRef.invokeMethodAsync("ReportPlanUrlError", message);
    } finally {
        clearTimeout(timeout);
    }
}
