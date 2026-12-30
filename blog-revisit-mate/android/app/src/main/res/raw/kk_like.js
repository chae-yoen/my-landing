// 깨비 앱: 글 아래 공감 버튼이 보이게 스크롤만 한다(누르는 건 사용자가 직접).
(function () {
  var n = 0;
  var iv = setInterval(function () {
    n++;
    var e = document.querySelector('.u_likeit_list_module, .blog_mobile_like_area, [class*="Interact__like_area"]');
    if (e) { e.scrollIntoView({block: 'center'}); clearInterval(iv); }
    if (n > 30) clearInterval(iv);
  }, 300);
})();
