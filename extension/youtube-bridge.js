/**
 * Lumina Dub Sync — YouTube MAIN-World Bridge
 * Safely inspects YouTube's live movie_player.getPlayerResponse() and ytInitialPlayerResponse
 * to retrieve fresh caption track URLs and livestream metadata even across YouTube SPA navigation.
 */
(function () {
  if (window.__luminaDubYoutubeBridgeLoaded) return;
  window.__luminaDubYoutubeBridgeLoaded = true;

  function extractYouTubePlayerInfo() {
    let playerResponse = null;
    try {
      const moviePlayer = document.getElementById("movie_player");
      if (moviePlayer && typeof moviePlayer.getPlayerResponse === "function") {
        playerResponse = moviePlayer.getPlayerResponse();
      }
    } catch {
      // Fall back to ytInitialPlayerResponse
    }

    if (!playerResponse && window.ytInitialPlayerResponse) {
      playerResponse = window.ytInitialPlayerResponse;
    }

    if (!playerResponse) {
      return { found: false, isLive: false, captionTracks: [], videoId: "", title: "" };
    }

    const details = playerResponse.videoDetails || {};
    const microformat =
      playerResponse.microformat && playerResponse.microformat.playerMicroformatRenderer
        ? playerResponse.microformat.playerMicroformatRenderer
        : {};
    const liveDetails = microformat.liveBroadcastDetails || {};

    const isLive = Boolean(
      details.isLiveContent && (details.isLive || liveDetails.isLiveNow)
    );

    const tracklist =
      playerResponse.captions &&
      playerResponse.captions.playerCaptionsTracklistRenderer &&
      Array.isArray(playerResponse.captions.playerCaptionsTracklistRenderer.captionTracks)
        ? playerResponse.captions.playerCaptionsTracklistRenderer.captionTracks
        : [];

    const captionTracks = tracklist
      .filter((t) => t && t.baseUrl)
      .map((t) => ({
        baseUrl: t.baseUrl,
        languageCode: t.languageCode || "",
        kind: t.kind || "",
        vssId: t.vssId || "",
        name:
          (t.name && (t.name.simpleText || (Array.isArray(t.name.runs) ? t.name.runs.map((r) => r.text).join("") : ""))) ||
          t.languageCode ||
          "",
      }));

    return {
      found: true,
      videoId: details.videoId || "",
      title: details.title || document.title || "",
      isLive,
      captionTracks,
    };
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== "LUMINA_DUB_CONTENT" || data.type !== "REQUEST_YT_INFO") {
      return;
    }
    const info = extractYouTubePlayerInfo();
    window.postMessage(
      {
        source: "LUMINA_DUB_YT_BRIDGE",
        type: "YT_INFO_RESPONSE",
        requestId: data.requestId,
        payload: info,
      },
      "*"
    );
  });
})();
