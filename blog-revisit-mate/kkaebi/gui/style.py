"""화이트 + 네이버 그린 테마."""

GREEN = "#03C75A"
GREEN_DARK = "#02A94C"
GREEN_LIGHT = "#E9F9EF"
TEXT = "#1E1E1E"
SUB = "#6B7280"
BORDER = "#E5E7EB"
RED = "#E5484D"
ORANGE = "#F59E0B"
BLUE = "#3B82F6"

STATUS_COLORS = {
    "pending": "#9CA3AF",
    "analyzing": BLUE,
    "generating": BLUE,
    "review": ORANGE,
    "approved": "#8B5CF6",
    "done": GREEN,
    "skipped": "#9CA3AF",
    "error": RED,
}

QSS = f"""
* {{ font-family: 'Pretendard', 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans CJK KR', sans-serif; font-size: 13px; color: {TEXT}; }}
QMainWindow, QDialog, QWidget#central {{ background: #FFFFFF; }}
QLabel#appTitle {{ font-size: 19px; font-weight: 800; color: {TEXT}; }}
QLabel#appTitle span {{ color: {GREEN}; }}
QLabel#sectionTitle {{ font-size: 14px; font-weight: 700; }}
QLabel#muted {{ color: {SUB}; }}
QLabel#chip {{ border-radius: 11px; padding: 3px 10px; font-weight: 600; }}
QFrame#card {{ background: #FFFFFF; border: 1px solid {BORDER}; border-radius: 12px; }}
QFrame#statCard {{ background: #FFFFFF; border: 1px solid {BORDER}; border-radius: 12px; }}
QFrame#candCard {{ background: #FAFAFA; border: 1px solid {BORDER}; border-radius: 10px; }}
QFrame#candCard[selected="true"] {{ background: {GREEN_LIGHT}; border: 2px solid {GREEN}; }}
QFrame#header {{ background: #FFFFFF; border-bottom: 1px solid {BORDER}; }}
QPushButton {{ background: #FFFFFF; border: 1px solid {BORDER}; border-radius: 8px; padding: 7px 14px; font-weight: 600; }}
QPushButton:hover {{ border-color: {GREEN}; color: {GREEN_DARK}; }}
QPushButton:disabled {{ color: #B8BCC4; border-color: #EFEFEF; background: #FAFAFA; }}
QPushButton#primary {{ background: {GREEN}; color: #FFFFFF; border: 1px solid {GREEN}; }}
QPushButton#primary:hover {{ background: {GREEN_DARK}; color: #FFFFFF; }}
QPushButton#primary:disabled {{ background: #A7E6C1; border-color: #A7E6C1; color: #FFFFFF; }}
QPushButton#danger {{ color: {RED}; }}
QPushButton#link {{ border: none; color: {GREEN_DARK}; text-decoration: underline; padding: 2px; text-align: left; }}
QLineEdit, QPlainTextEdit, QTextEdit, QSpinBox, QDoubleSpinBox, QComboBox {{ background: #FFFFFF; border: 1px solid {BORDER}; border-radius: 8px; padding: 6px 8px; selection-background-color: {GREEN}; }}
QLineEdit:focus, QPlainTextEdit:focus, QTextEdit:focus, QComboBox:focus {{ border: 1px solid {GREEN}; }}
QProgressBar {{ border: none; background: #EEF2F0; border-radius: 6px; height: 12px; text-align: center; font-size: 11px; }}
QProgressBar::chunk {{ background: {GREEN}; border-radius: 6px; }}
QTableWidget {{ border: 1px solid {BORDER}; border-radius: 10px; gridline-color: #F1F1F1; selection-background-color: {GREEN_LIGHT}; selection-color: {TEXT}; }}
QHeaderView::section {{ background: #F8FAF9; border: none; border-bottom: 1px solid {BORDER}; padding: 6px; font-weight: 700; }}
QTabWidget::pane {{ border: 1px solid {BORDER}; border-radius: 8px; }}
QTabBar::tab {{ padding: 8px 16px; border: none; }}
QTabBar::tab:selected {{ color: {GREEN_DARK}; border-bottom: 3px solid {GREEN}; font-weight: 700; }}
QCheckBox::indicator:checked, QRadioButton::indicator:checked {{ background: {GREEN}; border: 1px solid {GREEN}; border-radius: 7px; }}
QCheckBox::indicator, QRadioButton::indicator {{ width: 14px; height: 14px; border: 1px solid #C7CCD1; border-radius: 7px; background: white; }}
QScrollArea {{ border: none; }}
QSplitter::handle {{ background: #FFFFFF; }}
"""
