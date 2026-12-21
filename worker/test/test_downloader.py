from pathlib import Path

import pytest
from yt_dlp.utils import DownloadError

import downloader
from downloader import (
    OUTPUT_TEMPLATE,
    VIDEO_FORMAT,
    DownloadFailure,
    build_ydl_opts,
    classify_error,
    download,
    get_js_challenge_opts,
)


class TestFormat:
    def test_영상은_H264_avc1_MP4_1080p_이하_음성은_m4a로_제한한다(self):
        alternatives = VIDEO_FORMAT.split("/")
        assert len(alternatives) == 2
        for alt in alternatives:
            assert "[vcodec^=avc1]" in alt
            assert "[ext=mp4]" in alt
            # 긴 변 1920 이하 → 1440p·4K 제외 (가로·세로 영상 모두)
            assert "[width<=1920]" in alt and "[height<=1920]" in alt
        assert "+bestaudio[ext=m4a]" in alternatives[0]

    def test_짧은_변_기준_1080p를_우선한다_세로_영상이_480p로_떨어지지_않게(self, tmp_path):
        assert "[height<=1080]" not in VIDEO_FORMAT
        assert build_ydl_opts(tmp_path)["format_sort"] == ["res:1080"]

    @pytest.mark.parametrize(
        "formats, expected",
        [
            # 세로 영상(Shorts): 1080x1920 선택
            ([(480, 854), (720, 1280), (1080, 1920)], (1080, 1920)),
            # 가로 영상: 1920x1080 선택, 4K 제외
            ([(1280, 720), (1920, 1080), (3840, 2160)], (1920, 1080)),
            ([(1080, 1920), (2160, 3840)], (1080, 1920)),
        ],
    )
    def test_yt_dlp가_실제로_고르는_해상도(self, tmp_path, formats, expected):
        import yt_dlp

        fmts = [
            {
                "format_id": f"v{w}x{h}",
                "url": "https://example.invalid/v",
                "ext": "mp4",
                "vcodec": "avc1.640028",
                "acodec": "none",
                "width": w,
                "height": h,
                "protocol": "https",
            }
            for w, h in formats
        ] + [{"format_id": "a", "url": "https://example.invalid/a", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "protocol": "https"}]
        opts = {k: v for k, v in build_ydl_opts(tmp_path).items() if k in ("format", "format_sort", "merge_output_format")}
        with yt_dlp.YoutubeDL({**opts, "quiet": True, "simulate": True}) as ydl:
            info = ydl.process_ie_result(
                {"id": "Qk0JZ5ca6oU", "title": "t", "formats": fmts, "extractor": "test", "extractor_key": "Test", "webpage_url": "https://example.invalid"},
                download=False,
            )
        video = info["requested_formats"][0]
        assert (video["width"], video["height"]) == expected

    def test_MP4로_병합하고_파일명에_videoId를_넣는다(self, tmp_path):
        opts = build_ydl_opts(tmp_path)
        assert opts["format"] == VIDEO_FORMAT
        assert opts["merge_output_format"] == "mp4"
        assert opts["outtmpl"] == OUTPUT_TEMPLATE
        assert "[%(id)s]" in OUTPUT_TEMPLATE
        assert OUTPUT_TEMPLATE.startswith("%(channel)s - ")

    def test_완성본만_Drive에_두고_임시_파일은_로컬에서_처리한다(self, tmp_path):
        opts = build_ydl_opts(tmp_path)
        assert opts["paths"]["home"] == str(tmp_path)
        assert opts["paths"]["temp"] == str(downloader.TEMP_DIR)
        assert not str(downloader.TEMP_DIR).startswith(str(tmp_path))

    def test_오디오_추출_후처리는_없다(self, tmp_path):
        opts = build_ydl_opts(tmp_path)
        assert "postprocessors" not in opts
        assert opts["ignoreerrors"] is False
        assert opts["noplaylist"] is True

    def test_진행률_훅을_등록한다(self, tmp_path):
        hook = lambda d: None  # noqa: E731
        assert build_ydl_opts(tmp_path, hook)["progress_hooks"] == [hook]


class TestJsChallenge:
    def test_설치된_JS_런타임을_우선순위대로_등록한다(self, monkeypatch):
        found = {"node": "/x/node", "bun": "/x/bun"}
        monkeypatch.setattr(downloader.shutil, "which", lambda name: found.get(name))
        opts = get_js_challenge_opts()
        assert opts["js_runtimes"] == {"node": {"path": "/x/node"}, "bun": {"path": "/x/bun"}}
        assert list(opts["js_runtimes"]) == ["node", "bun"]
        assert opts["remote_components"] == ["ejs:github"]

    def test_런타임이_없으면_js_runtimes를_넣지_않는다(self, monkeypatch):
        monkeypatch.setattr(downloader.shutil, "which", lambda name: None)
        assert "js_runtimes" not in get_js_challenge_opts()


class TestClassify:
    @pytest.mark.parametrize(
        "message",
        [
            "ERROR: [youtube] abc: Private video. Sign in if you've been granted access",
            "ERROR: [youtube] abc: Video unavailable",
            "ERROR: [youtube] zzzzzzzzzzz: This video is unavailable",
            "ERROR: [youtube] abc: This video has been removed by the uploader",
            "ERROR: [youtube] abc: Join this channel to get access to members-only content",
            "ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate",
            "ERROR: [youtube] abc: The uploader has not made this video available in your country",
            "ERROR: [youtube] abc: This video contains content from X, who has blocked it on copyright grounds",
        ],
    )
    def test_영구_실패(self, message):
        assert classify_error(message) is True

    @pytest.mark.parametrize(
        "message",
        [
            "ERROR: unable to download video data: HTTP Error 503: Service Unavailable",
            "ERROR: [youtube] abc: Sign in to confirm you're not a bot",
            "ERROR: [Errno 54] Connection reset by peer",
            "ERROR: [youtube] abc: Requested format is not available",
        ],
    )
    def test_일시_실패(self, message):
        assert classify_error(message) is False


class FakeYDL:
    """yt_dlp.YoutubeDL 대역. 실제 다운로드 없이 파일 생성만 흉내 낸다."""

    def __init__(self, opts, info=None, error=None, writes=True):
        self.opts = opts
        self.info = info
        self.error = error
        self.writes = writes
        self.downloaded = False

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def extract_info(self, url, download=False):
        assert url == "https://www.youtube.com/watch?v=Qk0JZ5ca6oU"
        assert download is False
        if self.error:
            raise self.error
        return self.info

    def prepare_filename(self, info):
        home = Path(self.opts["paths"]["home"])
        return str(home / f"{info['channel']} - {info['title']} [{info['id']}].mp4")

    def process_ie_result(self, info, download=True):
        self.downloaded = True
        if self.writes:
            path = Path(self.prepare_filename(info))
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"mp4")


INFO = {"id": "Qk0JZ5ca6oU", "title": "How to make apps", "channel": "Google for Developers", "live_status": "not_live"}


def factory(holder, **kwargs):
    def make(opts):
        ydl = FakeYDL(opts, **kwargs)
        holder.append(ydl)
        return ydl

    return make


class TestDownload:
    def test_채널명_제목_videoId_mp4로_저장한다(self, tmp_path):
        made = []
        result = download("Qk0JZ5ca6oU", tmp_path, ydl_factory=factory(made, info=INFO))
        assert result.filepath == tmp_path / "Google for Developers - How to make apps [Qk0JZ5ca6oU].mp4"
        assert result.filepath.exists()
        assert result.already_existed is False
        assert result.channel == "Google for Developers"
        assert made[0].downloaded is True

    def test_이미_있는_파일이면_다시_받지_않는다(self, tmp_path):
        target = tmp_path / "Google for Developers - How to make apps [Qk0JZ5ca6oU].mp4"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"old")
        made = []
        result = download("Qk0JZ5ca6oU", tmp_path, ydl_factory=factory(made, info=INFO))
        assert result.already_existed is True
        assert made[0].downloaded is False
        assert target.read_bytes() == b"old"

    def test_yt_dlp_오류를_영구_일시로_분류한다(self, tmp_path):
        with pytest.raises(DownloadFailure) as e:
            download("Qk0JZ5ca6oU", tmp_path, ydl_factory=factory([], error=DownloadError("ERROR: [youtube] x: Private video")))
        assert e.value.permanent is True
        assert e.value.reason == "[youtube] x: Private video"

        with pytest.raises(DownloadFailure) as e:
            download("Qk0JZ5ca6oU", tmp_path, ydl_factory=factory([], error=DownloadError("ERROR: HTTP Error 503")))
        assert e.value.permanent is False

    @pytest.mark.parametrize("status", ["is_upcoming", "is_live"])
    def test_예정된_프리미어와_진행_중_라이브는_일시_실패(self, tmp_path, status):
        made = []
        with pytest.raises(DownloadFailure) as e:
            download("Qk0JZ5ca6oU", tmp_path, ydl_factory=factory(made, info={**INFO, "live_status": status}))
        assert e.value.permanent is False
        assert made[0].downloaded is False

    def test_다운로드_후_파일이_없으면_일시_실패(self, tmp_path):
        with pytest.raises(DownloadFailure) as e:
            download("Qk0JZ5ca6oU", tmp_path, ydl_factory=factory([], info=INFO, writes=False))
        assert e.value.permanent is False
