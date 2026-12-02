const form = document.getElementById("joinForm");
const input = document.getElementById("joinCode");
input.addEventListener("input", () => { input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, ""); });
form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!/^[A-Z0-9]{4}$/.test(input.value)) return (document.getElementById("joinMsg").textContent = "Hunt codes are 4 characters.");
  location.href = "/h/" + input.value;
});
