package io.atomity.generalcms.content;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.atomity.generalcms.shared.ApiException;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/** URL fields with internationalized domain names, without Spring or a database. */
class FieldValidatorTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final ContentTypeDefinition CAREER = ContentTypes.require(ContentTypes.CAREER);

    private static String storedApplyUrl(String url) {
        return FieldValidator.normalize(CAREER, JSON.createObjectNode().put("applyUrl", url)).get("applyUrl").asText();
    }

    private static boolean accepted(String url) {
        try {
            storedApplyUrl(url);
            return true;
        } catch (ApiException e) {
            return false;
        }
    }

    @Test
    void internationalizedHostnamesAreAccepted() {
        for (String url : List.of(
                "https://bücher.example/jobs",
                "https://例え.jp/apply",
                "http://BÜCHER.example",
                "https://user:secret@bücher.example:8443/jobs/über?ref=a&b=1#apply")) {
            assertThat(accepted(url)).as(url).isTrue();
        }
    }

    @Test
    void urlIsStoredExactlyAsEntered() {
        String url = "https://user@bücher.example:8443/jobs?ref=atomity#apply";
        assertThat(storedApplyUrl(url)).isEqualTo(url);
    }

    @Test
    void unicodeHostnameIsValidatedLikeItsPunycodeForm() {
        for (String template : List.of(
                "https://%s",
                "https://%s/jobs",
                "http://%s:8080/a?b=c#d",
                "https://user:pw@%s/",
                "https://%s:abc/",
                "ftp://%s/",
                "https://%s/a b")) {
            String unicode = template.formatted("bücher.example");
            String punycode = template.formatted("xn--bcher-kva.example");
            assertThat(accepted(unicode)).as(unicode).isEqualTo(accepted(punycode));
        }
    }

    @Test
    void malformedUrlsWithUnicodeHostnamesAreStillRejected() {
        for (String url : List.of(
                "ftp://bücher.example/jobs",
                "mailto:jobs@bücher.example",
                "bücher.example/jobs",
                "https://bü cher.example",
                "https://bücher.example/a b",
                "https://bücher.example:abc/",
                "https://bücher..example",
                "https://.bücher.example",
                "https://" + "ü".repeat(64) + ".example")) {
            assertThat(accepted(url)).as(url).isFalse();
        }
    }

    /** IDN mapping turns these full-width characters into / : @ ? #; they must not become URL delimiters. */
    @Test
    void fullWidthDelimitersInTheHostnameAreRejected() {
        for (String url : List.of(
                "https://evil.example\uFF0F.trusted.example/x",
                "https://example.org\uFF1A8080",
                "https://user\uFF20evil.example/",
                "https://example.org\uFF1Fq=1",
                "https://example.org\uFF03top",
                "https://bücher.example\uFF0F.trusted.example/x",
                "https://bücher.example\uFF1A8080/jobs")) {
            assertThat(accepted(url)).as(url).isFalse();
        }
    }

    @Test
    void otherUrlShapesWithUnicodeHostnames() {
        assertThat(accepted("HTTPS://bücher.example/jobs")).isTrue();
        String encoded = "https://bücher.example/jobs%20list?q=a%26b&name=J%C3%BCrgen";
        assertThat(storedApplyUrl(encoded)).isEqualTo(encoded);
        assertThat(accepted("http://[2001:db8::1]:8080/apply")).isTrue();
    }

    @Test
    void asciiUrlsBehaveAsBefore() {
        assertThat(storedApplyUrl("https://example.org/apply?x=1#y")).isEqualTo("https://example.org/apply?x=1#y");
        for (String url : List.of("https://exa_mple.org", "https://a..example", "https://example.org:abc/")) {
            assertThat(accepted(url)).as(url).isFalse();
        }
    }
}
