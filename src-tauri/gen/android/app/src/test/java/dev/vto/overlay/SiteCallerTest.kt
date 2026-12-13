package dev.vto.overlay

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SiteCallerTest {
    @Test
    fun onlyMatchingRemoteMainFramesCanReachTheSiteChannel() {
        val page = "https://example.org:443/lecture"
        assertTrue(siteCaller(true, page, "https://example.org"))
        assertTrue(siteCaller(true, "http://example.org:8190/a", "http://example.org:8190"))
        assertFalse(siteCaller(false, page, "https://example.org"))
        for (origin in listOf("http://example.org", "https://example.org:444", "https://other.org", "null")) {
            assertFalse(siteCaller(true, page, origin))
        }
        for (local in listOf(COMPANION_ORIGIN, "http://tauri.localhost", "file:///index.html", "about:blank")) {
            assertFalse(siteCaller(true, local, local))
        }
    }
}
